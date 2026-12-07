// ==============================================================================
// rol_sysproxy - Root Daemon for System-Wide Proxy (Login) vs Game-Only Proxy
// - Watches /private/var/tmp/rol_proxy_settings.json
// - When enabled && scope=="system":
//     1) Runs local 127.0.0.1:10808 HTTP CONNECT + HTTP + SOCKS5 relay
//        forwarding to upstream SOCKS5 (host:port with RFC 1929 user:pass auth)
//     2) Configures iOS Wi-Fi (en0) SCPreferences Proxies -> 127.0.0.1:10808
//        with LAN ExceptionsList (192.168.*, 10.*, 172.16.*, localhost)
//        so Safari/ASWebAuthenticationSession uses Proxy while LAN IP works!
// - When scope=="game" or enabled==false:
//     1) Clears iOS Wi-Fi Proxies (HTTPEnable=0, HTTPSEnable=0, SOCKSEnable=0)
//     2) Stops local relay (Game's internal POSIX connect() hook handles game)
// ==============================================================================

#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <sys/select.h>
#import <netinet/in.h>
#import <netinet/tcp.h>
#import <arpa/inet.h>
#import <netdb.h>
#import <ifaddrs.h>
#import <pthread.h>
#import <unistd.h>
#import <signal.h>
#import <string.h>
#import <errno.h>
#import <spawn.h>
#import <sys/wait.h>
#import <fcntl.h>
#include <notify.h>
#include <objc/message.h>

extern char **environ;
static const char *kUltraSmoothFlagPath = "/private/var/tmp/rol_ultra_smooth_enabled";
static const char *kUltraSmoothPrefPath = "/var/mobile/Library/Preferences/rol_ultra_smooth_enabled";
static const char *kAutoDimFlagPath     = "/private/var/tmp/rol_auto_dim_active";
static const char *kAutoDimPrefPath     = "/var/mobile/Library/Preferences/rol_auto_dim_active";
static const char *kClearRamReqPath     = "/private/var/tmp/rol_clear_ram.req";
static const char *kClearRamPrefPath    = "/var/mobile/Library/Preferences/rol_clear_ram.req";
static const char *kInGameTmpPath       = "/private/var/tmp/rol_in_game";
static const char *kInGamePrefPath      = "/var/mobile/Library/Preferences/rol_in_game";
static volatile int g_activeRelayClients = 0;

static const char *kProxyConfigPath = "/private/var/tmp/rol_proxy_settings.json";
static const char *kProxyPrefPath   = "/var/mobile/Library/Preferences/rol_proxy_settings.json";
static const char *kStatusPath      = "/private/var/tmp/rol_sysproxy_status.json";
static const char *kHealthPath      = "/private/var/tmp/rol_proxy_health.json";
static const int   kLocalRelayPort  = 10808;

struct UpstreamConfig {
    bool enabled;
    char scope[16]; // "off", "game", "system"
    char host[128];
    int  port;
    char user[128];
    char pass[128];
    // Proxy dự phòng (Backup Proxy) tự chuyển khi Proxy chính lỗi 3 lần liên tiếp
    char backup_host[128];
    int  backup_port;
    char backup_user[128];
    char backup_pass[128];
};

static pthread_mutex_t g_cfgLock = PTHREAD_MUTEX_INITIALIZER;
static UpstreamConfig g_cfg = {};
static volatile int  g_primaryFailStreak = 0;
static volatile bool g_usingBackup = false;
static volatile time_t g_backupSince = 0;
static volatile bool g_proxyDead = false;
static char g_lastProxyErr[128] = "";
static volatile bool g_relayShouldRun = false;
static volatile bool g_relayRunning = false;
static int g_listenFd = -1;
static pthread_t g_relayThread;

static NSString *getLocalLanIp() {
    NSString *result = @"N/A";
    struct ifaddrs *interfaces = NULL;
    if (getifaddrs(&interfaces) == 0) {
        for (struct ifaddrs *ifa = interfaces; ifa != NULL; ifa = ifa->ifa_next) {
            if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
            if (strcmp(ifa->ifa_name, "en0") == 0) {
                char buf[INET_ADDRSTRLEN] = {0};
                struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
                if (inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) {
                    result = [NSString stringWithUTF8String:buf];
                    break;
                }
            }
        }
        freeifaddrs(interfaces);
    }
    return result;
}

static bool sendAll(int fd, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, p + sent, len - sent, 0);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) continue;
            return false;
        }
        sent += (size_t)n;
    }
    return true;
}

static bool recvExact(int fd, void *buf, size_t len) {
    uint8_t *p = (uint8_t *)buf;
    size_t got = 0;
    while (got < len) {
        ssize_t n = recv(fd, p + got, len - got, 0);
        if (n <= 0) {
            if (n < 0 && errno == EINTR) continue;
            return false;
        }
        got += (size_t)n;
    }
    return true;
}

static void setSocketTimeouts(int fd, int sec) {
    struct timeval tv;
    tv.tv_sec = sec;
    tv.tv_usec = 0;
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
    setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
}

// Fallback DNS resolver via direct UDP to 8.8.8.8, 1.1.1.1, and Wi-Fi gateway (bypasses broken system DNS)
static bool resolveDnsFallback(const char *domain, struct in_addr *outAddr) {
    if (!domain || !domain[0] || !outAddr) return false;
    if (inet_pton(AF_INET, domain, outAddr) == 1) return true;

    uint8_t packet[512];
    memset(packet, 0, sizeof(packet));
    packet[0] = 0xAA; packet[1] = 0xBB;
    packet[2] = 0x01; packet[3] = 0x00;
    packet[4] = 0x00; packet[5] = 0x01;

    int idx = 12;
    const char *p = domain;
    while (*p) {
        const char *dot = strchr(p, '.');
        size_t len = dot ? (size_t)(dot - p) : strlen(p);
        if (len > 63 || idx + len + 1 >= 500) return false;
        packet[idx++] = (uint8_t)len;
        memcpy(packet + idx, p, len);
        idx += len;
        if (!dot) break;
        p = dot + 1;
    }
    packet[idx++] = 0x00;
    packet[idx++] = 0x00; packet[idx++] = 0x01; // QTYPE A
    packet[idx++] = 0x00; packet[idx++] = 0x01; // QCLASS IN
    size_t qlen = idx;

    const char *dnsServers[] = { "1.1.1.1", "8.8.8.8", "9.9.9.9", "192.168.31.1" };
    for (int s = 0; s < 4; s++) {
        int fd = socket(AF_INET, SOCK_DGRAM, 0);
        if (fd < 0) continue;
        struct timeval tv = { 2, 0 };
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

        struct sockaddr_in sin = {};
        sin.sin_family = AF_INET;
        sin.sin_port = htons(53);
        inet_pton(AF_INET, dnsServers[s], &sin.sin_addr);

        if (sendto(fd, packet, qlen, 0, (struct sockaddr *)&sin, sizeof(sin)) > 0) {
            uint8_t resp[512];
            ssize_t n = recv(fd, resp, sizeof(resp), 0);
            if (n > 12 && resp[0] == 0xAA && resp[1] == 0xBB && (resp[3] & 0x0F) == 0) {
                int rIdx = (int)qlen;
                int ancount = (resp[6] << 8) | resp[7];
                for (int a = 0; a < ancount && rIdx < n; a++) {
                    if ((resp[rIdx] & 0xC0) == 0xC0) {
                        rIdx += 2;
                    } else {
                        while (rIdx < n && resp[rIdx] != 0) rIdx += (resp[rIdx] + 1);
                        rIdx++;
                    }
                    if (rIdx + 10 > n) break;
                    uint16_t type = (resp[rIdx] << 8) | resp[rIdx + 1];
                    uint16_t rdlen = (resp[rIdx + 8] << 8) | resp[rIdx + 9];
                    rIdx += 10;
                    if (type == 1 && rdlen == 4 && rIdx + 4 <= n) {
                        memcpy(outAddr, resp + rIdx, 4);
                        close(fd);
                        return true;
                    }
                    rIdx += rdlen;
                }
            }
        }
        close(fd);
    }
    return false;
}

static void writeSysProxyHealth(const char *status, const char *activeHost, int activePort, int failCount, const char *errMsg) {
    @autoreleasepool {
        NSDictionary *h = @{
            @"status": [NSString stringWithUTF8String:status ?: "ok"],
            @"active_host": [NSString stringWithUTF8String:activeHost ?: ""],
            @"active_port": @(activePort),
            @"fail_count": @(failCount),
            @"error": [NSString stringWithUTF8String:errMsg ?: ""],
            @"source": @"rol_sysproxy",
            @"updated": @((long)[[NSDate date] timeIntervalSince1970])
        };
        NSData *d = [NSJSONSerialization dataWithJSONObject:h options:NSJSONWritingPrettyPrinted error:nil];
        if (d) {
            [d writeToFile:[NSString stringWithUTF8String:kHealthPath] atomically:NO];
            chmod(kHealthPath, 0666);
        }
    }
}

// Kết nối qua 1 máy chủ SOCKS5 cụ thể (trả về fd >= 0 hoặc -1 kèm lý do lỗi)
static int connectViaSingleSocks5(const char *pHost, int pPort, const char *pUser, const char *pPass,
                                  const char *targetHost, int targetPort, char *errOut, size_t errOutLen) {
    if (!pHost || pHost[0] == '\0' || pPort <= 0) {
        if (errOut) snprintf(errOut, errOutLen, "Chưa cấu hình Proxy");
        return -1;
    }

    struct addrinfo hints = {}, *res = NULL;
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    char portStr[16];
    snprintf(portStr, sizeof(portStr), "%d", pPort);
    if (getaddrinfo(pHost, portStr, &hints, &res) != 0 || !res) {
        struct in_addr fbAddr;
        if (!resolveDnsFallback(pHost, &fbAddr)) {
            if (errOut) snprintf(errOut, errOutLen, "Lỗi DNS (%s)", pHost);
            return -1;
        }
        char fbIp[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &fbAddr, fbIp, sizeof(fbIp));
        if (getaddrinfo(fbIp, portStr, &hints, &res) != 0 || !res) {
            if (errOut) snprintf(errOut, errOutLen, "Lỗi DNS (%s)", pHost);
            return -1;
        }
    }

    int upFd = -1;
    for (struct addrinfo *ai = res; ai != NULL; ai = ai->ai_next) {
        int fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (fd < 0) continue;
        setSocketTimeouts(fd, 8);
        if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) {
            upFd = fd;
            break;
        }
        close(fd);
    }
    freeaddrinfo(res);
    if (upFd < 0) {
        if (errOut) snprintf(errOut, errOutLen, "Proxy không phản hồi (errno=%d)", errno);
        return -1;
    }

    // 1. SOCKS5 Greeting
    bool hasAuth = (pUser && pUser[0] != '\0');
    uint8_t greet[4] = { 0x05, (uint8_t)(hasAuth ? 2 : 1), 0x00, 0x02 };
    if (!sendAll(upFd, greet, hasAuth ? 4 : 3)) {
        if (errOut) snprintf(errOut, errOutLen, "Lỗi gửi Greeting");
        close(upFd); return -1;
    }

    uint8_t gResp[2] = {0};
    if (!recvExact(upFd, gResp, 2) || gResp[0] != 0x05) {
        if (errOut) snprintf(errOut, errOutLen, "SOCKS5 không phản hồi");
        close(upFd); return -1;
    }

    // 2. RFC 1929 Username/Password Authentication
    if (gResp[1] == 0x02) {
        if (!hasAuth) {
            if (errOut) snprintf(errOut, errOutLen, "Proxy yêu cầu User/Pass");
            close(upFd); return -1;
        }
        size_t ulen = strlen(pUser);
        size_t plen = pPass ? strlen(pPass) : 0;
        if (ulen > 255) ulen = 255;
        if (plen > 255) plen = 255;
        uint8_t authBuf[520];
        size_t idx = 0;
        authBuf[idx++] = 0x01;
        authBuf[idx++] = (uint8_t)ulen;
        memcpy(authBuf + idx, pUser, ulen); idx += ulen;
        authBuf[idx++] = (uint8_t)plen;
        if (plen > 0) memcpy(authBuf + idx, pPass, plen); idx += plen;
        if (!sendAll(upFd, authBuf, idx)) {
            if (errOut) snprintf(errOut, errOutLen, "Lỗi gửi Auth");
            close(upFd); return -1;
        }

        uint8_t aResp[2] = {0};
        if (!recvExact(upFd, aResp, 2) || aResp[1] != 0x00) {
            if (errOut) snprintf(errOut, errOutLen, "Sai User/Pass Proxy");
            close(upFd); return -1;
        }
    } else if (gResp[1] != 0x00) {
        if (errOut) snprintf(errOut, errOutLen, "Proxy từ chối phương thức (0x%02x)", gResp[1]);
        close(upFd);
        return -1;
    }

    // 3. SOCKS5 CONNECT Request (IPv4 or Domain Name ATYP=0x03 for leak-free proxy DNS)
    uint8_t req[300];
    size_t rlen = 0;
    req[rlen++] = 0x05;
    req[rlen++] = 0x01; // CONNECT
    req[rlen++] = 0x00; // RSV

    struct in_addr ipv4;
    if (inet_pton(AF_INET, targetHost, &ipv4) == 1) {
        req[rlen++] = 0x01; // IPv4
        memcpy(req + rlen, &ipv4.s_addr, 4);
        rlen += 4;
    } else {
        size_t hlen = strlen(targetHost);
        if (hlen == 0 || hlen > 253) { close(upFd); return -1; }
        req[rlen++] = 0x03; // Domain name
        req[rlen++] = (uint8_t)hlen;
        memcpy(req + rlen, targetHost, hlen);
        rlen += hlen;
    }
    req[rlen++] = (uint8_t)((targetPort >> 8) & 0xFF);
    req[rlen++] = (uint8_t)(targetPort & 0xFF);

    if (!sendAll(upFd, req, rlen)) {
        if (errOut) snprintf(errOut, errOutLen, "Lỗi gửi CONNECT");
        close(upFd); return -1;
    }

    // 4. SOCKS5 CONNECT Reply
    uint8_t rep[4] = {0};
    if (!recvExact(upFd, rep, 4) || rep[0] != 0x05 || rep[1] != 0x00) {
        if (errOut) snprintf(errOut, errOutLen, "SOCKS5 CONNECT lỗi (0x%02x)", rep[1]);
        close(upFd);
        return -1;
    }
    if (rep[3] == 0x01) {
        uint8_t skip[6];
        if (!recvExact(upFd, skip, 6)) { close(upFd); return -1; }
    } else if (rep[3] == 0x03) {
        uint8_t dlen = 0;
        if (!recvExact(upFd, &dlen, 1)) { close(upFd); return -1; }
        uint8_t skip[260];
        if (!recvExact(upFd, skip, (size_t)dlen + 2)) { close(upFd); return -1; }
    } else if (rep[3] == 0x04) {
        uint8_t skip[18];
        if (!recvExact(upFd, skip, 18)) { close(upFd); return -1; }
    }

    setSocketTimeouts(upFd, 120);
    return upFd;
}

// Kết nối qua Upstream SOCKS5 kèm tự động chuyển sang Backup Proxy khi Proxy chính lỗi 3 lần liên tiếp
static int connectViaUpstreamSocks5(const char *targetHost, int targetPort) {
    UpstreamConfig cfg;
    bool useBackupNow = false;
    time_t nowSec = time(NULL);
    pthread_mutex_lock(&g_cfgLock);
    cfg = g_cfg;
    bool hasBackup = (cfg.backup_host[0] != '\0' && cfg.backup_port > 0);
    // Sau 10 phút dùng Backup, thử lại Proxy chính 1 lần để tự phục hồi nếu Proxy chính đã sống lại
    if (g_usingBackup && hasBackup && (nowSec - g_backupSince >= 600)) {
        g_usingBackup = false;
        g_primaryFailStreak = 0;
    }
    useBackupNow = (g_usingBackup && hasBackup);
    pthread_mutex_unlock(&g_cfgLock);

    char errBuf[128] = "";
    if (useBackupNow) {
        int bfd = connectViaSingleSocks5(cfg.backup_host, cfg.backup_port, cfg.backup_user, cfg.backup_pass,
                                         targetHost, targetPort, errBuf, sizeof(errBuf));
        if (bfd >= 0) {
            pthread_mutex_lock(&g_cfgLock);
            g_proxyDead = false;
            g_lastProxyErr[0] = '\0';
            pthread_mutex_unlock(&g_cfgLock);
            return bfd;
        }
        pthread_mutex_lock(&g_cfgLock);
        g_proxyDead = true;
        snprintf(g_lastProxyErr, sizeof(g_lastProxyErr), "Backup lỗi: %s", errBuf);
        pthread_mutex_unlock(&g_cfgLock);
        writeSysProxyHealth("dead", cfg.backup_host, cfg.backup_port, 3, g_lastProxyErr);
        return -1;
    }

    int pfd = connectViaSingleSocks5(cfg.host, cfg.port, cfg.user, cfg.pass,
                                     targetHost, targetPort, errBuf, sizeof(errBuf));
    if (pfd >= 0) {
        bool wasBad = false;
        pthread_mutex_lock(&g_cfgLock);
        wasBad = (g_primaryFailStreak > 0 || g_proxyDead || g_usingBackup);
        g_primaryFailStreak = 0;
        g_proxyDead = false;
        g_usingBackup = false;
        g_lastProxyErr[0] = '\0';
        pthread_mutex_unlock(&g_cfgLock);
        if (wasBad) writeSysProxyHealth("ok", cfg.host, cfg.port, 0, "");
        return pfd;
    }

    // Proxy chính lỗi -> tăng đếm; đạt 3 lần sẽ báo chết ngay hoặc tự chuyển sang Backup Proxy!
    int fails = 0;
    pthread_mutex_lock(&g_cfgLock);
    fails = ++g_primaryFailStreak;
    snprintf(g_lastProxyErr, sizeof(g_lastProxyErr), "%s", errBuf);
    if (fails >= 3 && hasBackup) {
        g_usingBackup = true;
        g_backupSince = nowSec;
        g_primaryFailStreak = 0;
        NSLog(@"[rol_sysproxy] 🔁 Proxy chính (%s:%d) lỗi 3 lần (%s) -> Tự động chuyển sang Backup Proxy (%s:%d)!",
              cfg.host, cfg.port, errBuf, cfg.backup_host, cfg.backup_port);
    } else if (fails >= 3) {
        g_proxyDead = true;
    }
    pthread_mutex_unlock(&g_cfgLock);

    if (hasBackup && fails >= 3) {
        char bErr[128] = "";
        int bfd = connectViaSingleSocks5(cfg.backup_host, cfg.backup_port, cfg.backup_user, cfg.backup_pass,
                                         targetHost, targetPort, bErr, sizeof(bErr));
        if (bfd >= 0) {
            writeSysProxyHealth("backup_active", cfg.backup_host, cfg.backup_port, 0, errBuf);
            return bfd;
        }
        writeSysProxyHealth("dead", cfg.backup_host, cfg.backup_port, fails, bErr);
        return -1;
    }

    if (fails >= 3) {
        writeSysProxyHealth("dead", cfg.host, cfg.port, fails, errBuf);
    }
    return -1;
}

static void pumpBidirectional(int cfd, int ufd) {
    uint8_t buf[16384];
    int maxFd = (cfd > ufd ? cfd : ufd) + 1;
    while (g_relayShouldRun) {
        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(cfd, &rfds);
        FD_SET(ufd, &rfds);
        struct timeval tv = { 180, 0 };
        int rc = select(maxFd, &rfds, NULL, NULL, &tv);
        if (rc <= 0) break;
        if (FD_ISSET(cfd, &rfds)) {
            ssize_t n = recv(cfd, buf, sizeof(buf), 0);
            if (n <= 0) break;
            if (!sendAll(ufd, buf, (size_t)n)) break;
        }
        if (FD_ISSET(ufd, &rfds)) {
            ssize_t n = recv(ufd, buf, sizeof(buf), 0);
            if (n <= 0) break;
            if (!sendAll(cfd, buf, (size_t)n)) break;
        }
    }
}

static void *handleClientThreadInner(int cfd);
static void *handleClientThread(void *arg) {
    int cfd = (int)(intptr_t)arg;
    handleClientThreadInner(cfd);
    __sync_fetch_and_sub(&g_activeRelayClients, 1);
    return NULL;
}

static void *handleClientThreadInner(int cfd) {
    setSocketTimeouts(cfd, 15);

    uint8_t peek = 0;
    ssize_t pn = recv(cfd, &peek, 1, MSG_PEEK);
    if (pn <= 0) { close(cfd); return NULL; }

    // Case 1: Local SOCKS5 client -> unwrap & forward to upstream SOCKS5
    if (peek == 0x05) {
        uint8_t hdr[2];
        if (!recvExact(cfd, hdr, 2) || hdr[0] != 0x05) { close(cfd); return NULL; }
        uint8_t methods[256];
        if (hdr[1] > 0 && !recvExact(cfd, methods, hdr[1])) { close(cfd); return NULL; }
        uint8_t noAuth[2] = { 0x05, 0x00 };
        if (!sendAll(cfd, noAuth, 2)) { close(cfd); return NULL; }

        uint8_t req[4];
        if (!recvExact(cfd, req, 4) || req[0] != 0x05 || req[1] != 0x01) { close(cfd); return NULL; }
        char host[260] = {0};
        if (req[3] == 0x01) {
            uint8_t ip[4];
            if (!recvExact(cfd, ip, 4)) { close(cfd); return NULL; }
            snprintf(host, sizeof(host), "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
        } else if (req[3] == 0x03) {
            uint8_t dlen = 0;
            if (!recvExact(cfd, &dlen, 1)) { close(cfd); return NULL; }
            if (!recvExact(cfd, host, dlen)) { close(cfd); return NULL; }
            host[dlen] = '\0';
        } else {
            close(cfd);
            return NULL;
        }
        uint8_t pbuf[2];
        if (!recvExact(cfd, pbuf, 2)) { close(cfd); return NULL; }
        int port = ((int)pbuf[0] << 8) | (int)pbuf[1];

        int ufd = connectViaUpstreamSocks5(host, port);
        if (ufd < 0) {
            uint8_t failRep[10] = { 0x05, 0x05, 0x00, 0x01, 0,0,0,0, 0,0 };
            sendAll(cfd, failRep, 10);
            close(cfd);
            return NULL;
        }
        uint8_t okRep[10] = { 0x05, 0x00, 0x00, 0x01, 127,0,0,1, 0,0 };
        if (!sendAll(cfd, okRep, 10)) { close(ufd); close(cfd); return NULL; }
        setSocketTimeouts(cfd, 120);
        pumpBidirectional(cfd, ufd);
        close(ufd);
        close(cfd);
        return NULL;
    }

    // Case 2: HTTP CONNECT or plain HTTP proxy request
    char reqBuf[8192];
    size_t total = 0;
    char *hdrEnd = NULL;
    while (total < sizeof(reqBuf) - 1) {
        ssize_t n = recv(cfd, reqBuf + total, sizeof(reqBuf) - 1 - total, 0);
        if (n <= 0) { close(cfd); return NULL; }
        total += (size_t)n;
        reqBuf[total] = '\0';
        hdrEnd = strstr(reqBuf, "\r\n\r\n");
        if (hdrEnd) break;
    }
    if (!hdrEnd) { close(cfd); return NULL; }

    char method[16] = {0}, target[1024] = {0}, version[16] = {0};
    if (sscanf(reqBuf, "%15s %1023s %15s", method, target, version) < 2) {
        close(cfd);
        return NULL;
    }

    if (strcasecmp(method, "CONNECT") == 0) {
        char host[260] = {0};
        int port = 443;
        char *colon = strrchr(target, ':');
        if (colon) {
            size_t hlen = (size_t)(colon - target);
            if (hlen >= sizeof(host)) hlen = sizeof(host) - 1;
            memcpy(host, target, hlen);
            host[hlen] = '\0';
            port = atoi(colon + 1);
        } else {
            snprintf(host, sizeof(host), "%s", target);
        }
        // Strip IPv6 brackets if any
        if (host[0] == '[' && host[strlen(host)-1] == ']') {
            memmove(host, host + 1, strlen(host) - 2);
            host[strlen(host) - 2] = '\0';
        }
        int ufd = connectViaUpstreamSocks5(host, port);
        if (ufd < 0) {
            const char *err = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";
            sendAll(cfd, err, strlen(err));
            close(cfd);
            return NULL;
        }
        const char *ok = "HTTP/1.1 200 Connection Established\r\n\r\n";
        if (!sendAll(cfd, ok, strlen(ok))) { close(ufd); close(cfd); return NULL; }
        // Forward any leftover bytes after \r\n\r\n
        size_t consumed = (size_t)((hdrEnd + 4) - reqBuf);
        if (total > consumed) {
            if (!sendAll(ufd, reqBuf + consumed, total - consumed)) { close(ufd); close(cfd); return NULL; }
        }
        setSocketTimeouts(cfd, 120);
        pumpBidirectional(cfd, ufd);
        close(ufd);
        close(cfd);
        return NULL;
    } else {
        // Plain HTTP proxy request: GET http://host[:port]/path HTTP/1.1
        char host[260] = {0};
        int port = 80;
        const char *pathStart = "/";
        if (strncasecmp(target, "http://", 7) == 0) {
            const char *h = target + 7;
            const char *slash = strchr(h, '/');
            char hostPort[300] = {0};
            if (slash) {
                size_t l = (size_t)(slash - h);
                if (l >= sizeof(hostPort)) l = sizeof(hostPort) - 1;
                memcpy(hostPort, h, l);
                pathStart = slash;
            } else {
                snprintf(hostPort, sizeof(hostPort), "%s", h);
            }
            char *colon = strchr(hostPort, ':');
            if (colon) {
                *colon = '\0';
                port = atoi(colon + 1);
            }
            snprintf(host, sizeof(host), "%s", hostPort);
        } else {
            // Parse Host: header
            const char *hh = strcasestr(reqBuf, "\r\nHost:");
            if (hh) {
                hh += 7;
                while (*hh == ' ' || *hh == '\t') hh++;
                const char *eol = strstr(hh, "\r\n");
                if (eol) {
                    size_t l = (size_t)(eol - hh);
                    if (l >= sizeof(host)) l = sizeof(host) - 1;
                    memcpy(host, hh, l);
                    host[l] = '\0';
                    char *colon = strchr(host, ':');
                    if (colon) { *colon = '\0'; port = atoi(colon + 1); }
                }
            }
            pathStart = target;
        }
        if (host[0] == '\0') { close(cfd); return NULL; }

        int ufd = connectViaUpstreamSocks5(host, port);
        if (ufd < 0) {
            const char *err = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n";
            sendAll(cfd, err, strlen(err));
            close(cfd);
            return NULL;
        }
        // Rewrite request line to relative path + send remaining headers/body
        const char *firstEol = strstr(reqBuf, "\r\n");
        if (!firstEol) { close(ufd); close(cfd); return NULL; }
        char reqLine[1200];
        int rlLen = snprintf(reqLine, sizeof(reqLine), "%s %s %s", method, pathStart, version[0] ? version : "HTTP/1.1");
        if (!sendAll(ufd, reqLine, (size_t)rlLen) ||
            !sendAll(ufd, firstEol, total - (size_t)(firstEol - reqBuf))) {
            close(ufd);
            close(cfd);
            return NULL;
        }
        setSocketTimeouts(cfd, 120);
        pumpBidirectional(cfd, ufd);
        close(ufd);
        close(cfd);
        return NULL;
    }
}

static void *relayAcceptLoop(void *arg) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) { g_relayRunning = false; return NULL; }

    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));

    struct sockaddr_in addr = {};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(kLocalRelayPort);

    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(fd, 64) != 0) {
        close(fd);
        g_relayRunning = false;
        return NULL;
    }

    g_listenFd = fd;
    g_relayRunning = true;

    while (g_relayShouldRun) {
        struct sockaddr_in caddr;
        socklen_t clen = sizeof(caddr);
        int cfd = accept(fd, (struct sockaddr *)&caddr, &clen);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (__sync_fetch_and_add(&g_activeRelayClients, 0) >= 48) {
            close(cfd);
            continue;
        }
        pthread_t th;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        pthread_attr_setstacksize(&attr, 128 * 1024);
        __sync_fetch_and_add(&g_activeRelayClients, 1);
        if (pthread_create(&th, &attr, handleClientThread, (void *)(intptr_t)cfd) != 0) {
            __sync_fetch_and_sub(&g_activeRelayClients, 1);
            close(cfd);
        }
        pthread_attr_destroy(&attr);
    }

    if (g_listenFd >= 0) {
        int tmp = g_listenFd;
        g_listenFd = -1;
        close(tmp);
    }
    g_relayRunning = false;
    return NULL;
}

static void startRelay() {
    if (g_relayRunning) return;
    g_relayShouldRun = true;
    pthread_create(&g_relayThread, NULL, relayAcceptLoop, NULL);
    pthread_detach(g_relayThread);
    for (int i = 0; i < 20 && !g_relayRunning; i++) usleep(50000);
}

static void stopRelay() {
    g_relayShouldRun = false;
    if (g_listenFd >= 0) {
        int tmp = g_listenFd;
        g_listenFd = -1;
        shutdown(tmp, SHUT_RDWR);
        close(tmp);
    }
    for (int i = 0; i < 20 && g_relayRunning; i++) usleep(50000);
}

// Configure iOS Wi-Fi (en0 / IEEE80211) proxy via SystemConfiguration SCPreferences (resolved dynamically via dlsym)
static bool applySystemWifiProxy(bool enable) {
    static void *scHandle = NULL;
    if (!scHandle) scHandle = dlopen("/System/Library/Frameworks/SystemConfiguration.framework/SystemConfiguration", RTLD_LAZY);
    if (!scHandle) return false;

    typedef void* (*fn_SCPreferencesCreate)(CFAllocatorRef, CFStringRef, CFStringRef);
    typedef Boolean (*fn_SCPreferencesLock)(void*, Boolean);
    typedef Boolean (*fn_SCPreferencesUnlock)(void*);
    typedef Boolean (*fn_SCPreferencesCommitChanges)(void*);
    typedef Boolean (*fn_SCPreferencesApplyChanges)(void*);
    typedef void* (*fn_SCNetworkSetCopyCurrent)(void*);
    typedef CFArrayRef (*fn_SCNetworkSetCopyServices)(void*);
    typedef Boolean (*fn_SCNetworkServiceGetEnabled)(void*);
    typedef void* (*fn_SCNetworkServiceGetInterface)(void*);
    typedef CFStringRef (*fn_SCNetworkInterfaceGetInterfaceType)(void*);
    typedef CFStringRef (*fn_SCNetworkInterfaceGetBSDName)(void*);
    typedef void* (*fn_SCNetworkServiceCopyProtocol)(void*, CFStringRef);
    typedef CFDictionaryRef (*fn_SCNetworkProtocolGetConfiguration)(void*);
    typedef Boolean (*fn_SCNetworkProtocolSetConfiguration)(void*, CFDictionaryRef);

    auto pCreate   = (fn_SCPreferencesCreate)dlsym(scHandle, "SCPreferencesCreate");
    auto pLock     = (fn_SCPreferencesLock)dlsym(scHandle, "SCPreferencesLock");
    auto pUnlock   = (fn_SCPreferencesUnlock)dlsym(scHandle, "SCPreferencesUnlock");
    auto pCommit   = (fn_SCPreferencesCommitChanges)dlsym(scHandle, "SCPreferencesCommitChanges");
    auto pApply    = (fn_SCPreferencesApplyChanges)dlsym(scHandle, "SCPreferencesApplyChanges");
    auto pCurSet   = (fn_SCNetworkSetCopyCurrent)dlsym(scHandle, "SCNetworkSetCopyCurrent");
    auto pServices = (fn_SCNetworkSetCopyServices)dlsym(scHandle, "SCNetworkSetCopyServices");
    auto pSvcEn    = (fn_SCNetworkServiceGetEnabled)dlsym(scHandle, "SCNetworkServiceGetEnabled");
    auto pSvcIf    = (fn_SCNetworkServiceGetInterface)dlsym(scHandle, "SCNetworkServiceGetInterface");
    auto pIfType   = (fn_SCNetworkInterfaceGetInterfaceType)dlsym(scHandle, "SCNetworkInterfaceGetInterfaceType");
    auto pIfBsd    = (fn_SCNetworkInterfaceGetBSDName)dlsym(scHandle, "SCNetworkInterfaceGetBSDName");
    auto pCopyProto= (fn_SCNetworkServiceCopyProtocol)dlsym(scHandle, "SCNetworkServiceCopyProtocol");
    auto pGetCfg   = (fn_SCNetworkProtocolGetConfiguration)dlsym(scHandle, "SCNetworkProtocolGetConfiguration");
    auto pSetCfg   = (fn_SCNetworkProtocolSetConfiguration)dlsym(scHandle, "SCNetworkProtocolSetConfiguration");

    if (!pCreate || !pLock || !pUnlock || !pCommit || !pApply || !pCurSet || !pServices ||
        !pSvcEn || !pSvcIf || !pIfType || !pIfBsd || !pCopyProto || !pGetCfg || !pSetCfg) {
        printf("[applySystemWifiProxy] dlsym failed!\n");
        return false;
    }

    void *prefs = pCreate(kCFAllocatorDefault, CFSTR("com.blue.rolsysproxy"), NULL);
    if (!prefs) {
        printf("[applySystemWifiProxy] SCPreferencesCreate failed!\n");
        return false;
    }

    if (!pLock(prefs, true)) {
        printf("[applySystemWifiProxy] SCPreferencesLock failed!\n");
        CFRelease((CFTypeRef)prefs);
        return false;
    }

    bool modified = false;
    bool alreadyMatches = false;
    void *currentSet = pCurSet(prefs);
    if (currentSet) {
        CFArrayRef services = pServices(currentSet);
        if (services) {
            CFIndex count = CFArrayGetCount(services);
            for (CFIndex i = 0; i < count; i++) {
                void *svc = (void *)CFArrayGetValueAtIndex(services, i);
                if (!svc || !pSvcEn(svc)) continue;
                void *iface = pSvcIf(svc);
                if (!iface) continue;
                CFStringRef ifType = pIfType(iface);
                CFStringRef bsdName = pIfBsd(iface);
                bool isWifi = (ifType && CFEqual(ifType, CFSTR("IEEE80211"))) ||
                              (bsdName && CFEqual(bsdName, CFSTR("en0")));
                if (!isWifi) continue;

                void *proto = pCopyProto(svc, CFSTR("Proxies"));
                if (!proto) continue;

                CFDictionaryRef oldCfg = pGetCfg(proto);
                NSDictionary *oldDict = (__bridge NSDictionary *)oldCfg;
                if (enable) {
                    bool curHttpEn  = [oldDict[@"HTTPEnable"] intValue] == 1;
                    bool curHttpsEn = [oldDict[@"HTTPSEnable"] intValue] == 1;
                    bool curSocksEn = [oldDict[@"SOCKSEnable"] intValue] == 0;
                    bool curHostOk  = [oldDict[@"HTTPProxy"] isEqual:@"127.0.0.1"] && [oldDict[@"HTTPSProxy"] isEqual:@"127.0.0.1"];
                    bool curPortOk  = [oldDict[@"HTTPPort"] intValue] == kLocalRelayPort && [oldDict[@"HTTPSPort"] intValue] == kLocalRelayPort;
                    if (curHttpEn && curHttpsEn && curSocksEn && curHostOk && curPortOk) {
                        alreadyMatches = true;
                        CFRelease((CFTypeRef)proto);
                        continue;
                    }
                } else {
                    bool allOff = ([oldDict[@"HTTPEnable"] intValue] == 0) &&
                                  ([oldDict[@"HTTPSEnable"] intValue] == 0) &&
                                  ([oldDict[@"SOCKSEnable"] intValue] == 0);
                    if (allOff) {
                        alreadyMatches = true;
                        CFRelease((CFTypeRef)proto);
                        continue;
                    }
                }

                NSMutableDictionary *newCfg = oldDict ? [oldDict mutableCopy] : [NSMutableDictionary dictionary];

                if (enable) {
                    newCfg[@"HTTPEnable"] = @1;
                    newCfg[@"HTTPProxy"] = @"127.0.0.1";
                    newCfg[@"HTTPPort"] = @(kLocalRelayPort);
                    newCfg[@"HTTPSEnable"] = @1;
                    newCfg[@"HTTPSProxy"] = @"127.0.0.1";
                    newCfg[@"HTTPSPort"] = @(kLocalRelayPort);
                    // Do NOT enable SOCKSEnable on iOS system Wi-Fi because Apple mDNSResponder/DNS
                    // will attempt UDP DNS through local TCP relay and fail with 'Lỗi DNS'!
                    newCfg[@"SOCKSEnable"] = @0;
                    [newCfg removeObjectForKey:@"SOCKSProxy"];
                    [newCfg removeObjectForKey:@"SOCKSPort"];
                    newCfg[@"ProxyAutoConfigEnable"] = @0;
                    newCfg[@"ExceptionsList"] = @[
                        @"127.0.0.1", @"localhost", @"*.local",
                        @"192.168.*", @"10.*", @"169.254.*",
                        @"172.16.0.0/12", @"172.16.*", @"172.17.*", @"172.18.*", @"172.19.*",
                        @"172.20.*", @"172.21.*", @"172.22.*", @"172.23.*", @"172.24.*",
                        @"172.25.*", @"172.26.*", @"172.27.*", @"172.28.*", @"172.29.*",
                        @"172.30.*", @"172.31.*"
                    ];
                } else {
                    newCfg[@"HTTPEnable"] = @0;
                    newCfg[@"HTTPSEnable"] = @0;
                    newCfg[@"SOCKSEnable"] = @0;
                    [newCfg removeObjectForKey:@"HTTPProxy"];
                    [newCfg removeObjectForKey:@"HTTPPort"];
                    [newCfg removeObjectForKey:@"HTTPSProxy"];
                    [newCfg removeObjectForKey:@"HTTPSPort"];
                    [newCfg removeObjectForKey:@"SOCKSProxy"];
                    [newCfg removeObjectForKey:@"SOCKSPort"];
                }

                if (pSetCfg(proto, (__bridge CFDictionaryRef)newCfg)) {
                    modified = true;
                    printf("[applySystemWifiProxy] SCNetworkProtocolSetConfiguration (enable=%d) succeeded!\n", (int)enable);
                } else {
                    printf("[applySystemWifiProxy] SCNetworkProtocolSetConfiguration FAILED!\n");
                }
                CFRelease((CFTypeRef)proto);
            }
            CFRelease(services);
        }
        CFRelease((CFTypeRef)currentSet);
    }

    bool ok = alreadyMatches;
    if (modified) {
        if (pCommit(prefs)) {
            ok = pApply(prefs);
            printf("[applySystemWifiProxy] Commit & Apply: ok=%d\n", ok);
        } else {
            printf("[applySystemWifiProxy] Commit failed!\n");
        }
    }
    pUnlock(prefs);
    CFRelease((CFTypeRef)prefs);
    return ok;
}

static NSString *findNewestFileMatching(NSArray<NSString *> *fixedPaths, const char *containerFilename, time_t *outMtime) {
    NSString *bestPath = nil;
    time_t bestMtime = 0;
    for (NSString *p in fixedPaths) {
        struct stat st = {};
        if (stat(p.UTF8String, &st) == 0 && st.st_mtime >= bestMtime) {
            bestMtime = st.st_mtime;
            bestPath = p;
        }
    }
    if (containerFilename && containerFilename[0]) {
        NSString *baseDir = @"/var/mobile/Containers/Data/Application";
        NSString *fn = [NSString stringWithUTF8String:containerFilename];
        NSArray<NSString *> *uuids = [[NSFileManager defaultManager] contentsOfDirectoryAtPath:baseDir error:nil];
        for (NSString *uuid in uuids) {
            NSString *cand = [[baseDir stringByAppendingPathComponent:uuid]
                              stringByAppendingPathComponent:[@"Documents" stringByAppendingPathComponent:fn]];
            struct stat st = {};
            if (stat(cand.UTF8String, &st) == 0 && st.st_mtime > bestMtime) {
                bestMtime = st.st_mtime;
                bestPath = cand;
            }
        }
    }
    if (outMtime) *outMtime = bestMtime;
    return bestPath;
}

static bool isGameLoggedInNow(time_t *outSigMtime) {
    time_t sigMtime = 0;
    NSString *sigPath = findNewestFileMatching(
        @[ [NSString stringWithUTF8String:kInGamePrefPath], [NSString stringWithUTF8String:kInGameTmpPath] ],
        "rol_in_game",
        &sigMtime
    );
    if (outSigMtime) *outSigMtime = sigMtime;
    if (!sigPath || sigMtime == 0) return false;
    // Nếu file tín hiệu quá cũ (> 45s không được game heartbeat cập nhật), coi như game chưa vào thế giới / đã thoát
    if ((time(NULL) - sigMtime) > 45) return false;
    NSString *val = [NSString stringWithContentsOfFile:sigPath encoding:NSUTF8StringEncoding error:nil];
    if (!val) return false;
    NSString *trimmed = [val stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return [trimmed hasPrefix:@"1"];
}

static void syncProxyConfigToGameContainers(NSData *data, time_t srcMtime) {
    if (!data || data.length == 0) return;
    NSString *baseDir = @"/var/mobile/Containers/Data/Application";
    NSFileManager *fm = [NSFileManager defaultManager];
    NSArray<NSString *> *uuids = [fm contentsOfDirectoryAtPath:baseDir error:nil];
    for (NSString *uuid in uuids) {
        NSString *appDataDir = [baseDir stringByAppendingPathComponent:uuid];
        NSString *metaPath = [appDataDir stringByAppendingPathComponent:@".com.apple.mobile_container_manager.metadata.plist"];
        NSDictionary *meta = [NSDictionary dictionaryWithContentsOfFile:metaPath];
        NSString *bundleId = [meta[@"MCMMetadataIdentifier"] isKindOfClass:[NSString class]] ? meta[@"MCMMetadataIdentifier"] : @"";
        NSString *docsDir = [appDataDir stringByAppendingPathComponent:@"Documents"];
        NSString *devIdMarker = [docsDir stringByAppendingPathComponent:@"rol_device_id.conf"];
        if (![bundleId isEqualToString:@"app.realmoflegends.game"] && ![fm fileExistsAtPath:devIdMarker]) {
            continue;
        }
        [fm createDirectoryAtPath:docsDir withIntermediateDirectories:YES attributes:nil error:nil];
        NSString *cand = [docsDir stringByAppendingPathComponent:@"rol_proxy_settings.json"];
        NSData *existing = [NSData dataWithContentsOfFile:cand];
        if (existing && [existing isEqualToData:data]) continue;
        struct stat stCand = {};
        bool shouldWrite = (stat(cand.UTF8String, &stCand) != 0 || srcMtime >= stCand.st_mtime);
        if (!shouldWrite && existing) {
            NSDictionary *exDict = [NSJSONSerialization JSONObjectWithData:existing options:0 error:nil];
            NSString *exHost = ([exDict isKindOfClass:[NSDictionary class]] && [exDict[@"host"] isKindOfClass:[NSString class]]) ? exDict[@"host"] : @"";
            NSString *exScope = ([exDict isKindOfClass:[NSDictionary class]] && [exDict[@"scope"] isKindOfClass:[NSString class]]) ? exDict[@"scope"] : @"";
            bool exExplicit = ([exDict isKindOfClass:[NSDictionary class]] && [exDict[@"explicit"] boolValue]);
            if (![exDict[@"enabled"] boolValue] && exHost.length == 0 && !exExplicit && ![exScope isEqualToString:@"off"]) {
                shouldWrite = true;
            }
        }
        if (shouldWrite) {
            if ([data writeToFile:cand atomically:YES]) {
                chown(cand.UTF8String, 501, 501);
                chmod(cand.UTF8String, 0666);
            }
        }
    }
}

static bool loadConfig(UpstreamConfig *out, bool *outHasCustomConfig) {
    memset(out, 0, sizeof(*out));
    strcpy(out->scope, "game");
    if (outHasCustomConfig) *outHasCustomConfig = false;

    time_t cfgMtime = 0;
    NSString *bestPath = findNewestFileMatching(
        @[ [NSString stringWithUTF8String:kProxyConfigPath], [NSString stringWithUTF8String:kProxyPrefPath] ],
        "rol_proxy_settings.json",
        &cfgMtime
    );
    NSData *data = bestPath ? [NSData dataWithContentsOfFile:bestPath] : nil;
    if (!data) return false;

    NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![dict isKindOfClass:[NSDictionary class]]) return false;

    // Bảo vệ khi game mới mở lần đầu trong App Sandbox chưa đọc được /var/tmp nên tạo file rỗng (enabled=false, host="")
    // KHÔNG áp dụng nếu config đã đánh dấu explicit=true hoặc scope="off" (tắt proxy chủ động từ Cluster/UI)!
    if ([bestPath hasPrefix:@"/var/mobile/Containers/Data/Application/"]) {
        NSString *candHost = [dict[@"host"] isKindOfClass:[NSString class]] ? dict[@"host"] : @"";
        NSString *candScope = [dict[@"scope"] isKindOfClass:[NSString class]] ? dict[@"scope"] : @"";
        bool isExplicitOff = [dict[@"explicit"] boolValue] || [candScope isEqualToString:@"off"];
        if (![dict[@"enabled"] boolValue] && candHost.length == 0 && !isExplicitOff) {
            time_t extMtime = 0;
            NSString *extPath = findNewestFileMatching(
                @[ [NSString stringWithUTF8String:kProxyConfigPath], [NSString stringWithUTF8String:kProxyPrefPath] ],
                NULL,
                &extMtime
            );
            NSData *extData = extPath ? [NSData dataWithContentsOfFile:extPath] : nil;
            NSDictionary *extDict = extData ? [NSJSONSerialization JSONObjectWithData:extData options:0 error:nil] : nil;
            NSString *extHost = ([extDict isKindOfClass:[NSDictionary class]] && [extDict[@"host"] isKindOfClass:[NSString class]]) ? extDict[@"host"] : @"";
            if (extHost.length > 0) {
                bestPath = extPath;
                data = extData;
                dict = extDict;
                cfgMtime = time(NULL);
            }
        }
    }

    if (outHasCustomConfig) *outHasCustomConfig = true;

    // Đồng bộ hai chiều giữa /var/tmp, Preferences và Container Documents của game (vượt rào iOS App Sandbox)
    if (bestPath && ![bestPath isEqualToString:[NSString stringWithUTF8String:kProxyConfigPath]]) {
        NSData *oldTmp = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:kProxyConfigPath]];
        if (!oldTmp || ![oldTmp isEqualToData:data]) {
            [data writeToFile:[NSString stringWithUTF8String:kProxyConfigPath] atomically:NO];
            chmod(kProxyConfigPath, 0666);
        }
    }
    if (bestPath && ![bestPath isEqualToString:[NSString stringWithUTF8String:kProxyPrefPath]]) {
        NSData *oldPref = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:kProxyPrefPath]];
        if (!oldPref || ![oldPref isEqualToData:data]) {
            [data writeToFile:[NSString stringWithUTF8String:kProxyPrefPath] atomically:YES];
            chown(kProxyPrefPath, 501, 501);
            chmod(kProxyPrefPath, 0666);
        }
    }
    syncProxyConfigToGameContainers(data, cfgMtime);

    out->enabled = [dict[@"enabled"] boolValue];
    NSString *scope = [dict[@"scope"] isKindOfClass:[NSString class]] ? dict[@"scope"] : (out->enabled ? @"system" : @"off");
    snprintf(out->scope, sizeof(out->scope), "%s", scope.UTF8String ?: "system");
    NSString *host = [dict[@"host"] isKindOfClass:[NSString class]] ? dict[@"host"] : @"";
    snprintf(out->host, sizeof(out->host), "%s", host.UTF8String ?: "");
    out->port = [dict[@"port"] intValue];
    NSString *user = [dict[@"user"] isKindOfClass:[NSString class]] ? dict[@"user"] : @"";
    snprintf(out->user, sizeof(out->user), "%s", user.UTF8String ?: "");
    NSString *pass = [dict[@"pass"] isKindOfClass:[NSString class]] ? dict[@"pass"] : @"";
    snprintf(out->pass, sizeof(out->pass), "%s", pass.UTF8String ?: "");
    NSString *bHost = [dict[@"backup_host"] isKindOfClass:[NSString class]] ? dict[@"backup_host"] : @"";
    snprintf(out->backup_host, sizeof(out->backup_host), "%s", bHost.UTF8String ?: "");
    out->backup_port = [dict[@"backup_port"] intValue];
    NSString *bUser = [dict[@"backup_user"] isKindOfClass:[NSString class]] ? dict[@"backup_user"] : @"";
    snprintf(out->backup_user, sizeof(out->backup_user), "%s", bUser.UTF8String ?: "");
    NSString *bPass = [dict[@"backup_pass"] isKindOfClass:[NSString class]] ? dict[@"backup_pass"] : @"";
    snprintf(out->backup_pass, sizeof(out->backup_pass), "%s", bPass.UTF8String ?: "");

    // QUY TẮC ANTI-BAN & PHẠM VI TOÀN MÁY:
    // - Nếu cấu hình là "system" (Phạm vi Toàn máy): LUÔN giữ nguyên "system" 100% thời gian (cả ngoài iOS, Safari, OAuth lẫn khi đang trong game)!
    // - Nếu cấu hình là "game" (Chỉ cho Game): khi CHƯA vào thế giới game (inGame == false, đang ở màn hình login/OAuth),
    //   tạm nâng lên "system" để trình duyệt đăng nhập đi qua SOCKS5; vào game xong mới trả về "game".
    if (out->enabled && out->host[0] != '\0' && out->port > 0 && strcmp(out->scope, "game") == 0) {
        if (!isGameLoggedInNow(NULL)) {
            snprintf(out->scope, sizeof(out->scope), "%s", "system");
        }
    }
    return true;
}

static bool loadConfig(UpstreamConfig *out) {
    return loadConfig(out, NULL);
}

static void writeStatus(const UpstreamConfig &cfg, bool wifiProxyOn) {
    @autoreleasepool {
        NSDictionary *st = @{
            @"enabled": @(cfg.enabled),
            @"scope": [NSString stringWithUTF8String:cfg.scope],
            @"wifi_proxy": @(wifiProxyOn),
            @"relay_running": @(g_relayRunning),
            @"relay_port": @(kLocalRelayPort),
            @"upstream_host": [NSString stringWithUTF8String:cfg.host],
            @"upstream_port": @(cfg.port),
            @"backup_host": [NSString stringWithUTF8String:cfg.backup_host],
            @"backup_port": @(cfg.backup_port),
            @"using_backup": @(g_usingBackup),
            @"proxy_dead": @(g_proxyDead),
            @"lan_ip": getLocalLanIp(),
            @"updated": @((long)[[NSDate date] timeIntervalSince1970])
        };
        NSData *d = [NSJSONSerialization dataWithJSONObject:st options:NSJSONWritingPrettyPrinted error:nil];
        if (d) {
            [d writeToFile:[NSString stringWithUTF8String:kStatusPath] atomically:NO];
            chmod(kStatusPath, 0666);
        }
    }
}

static void reconcileNow(bool force) {
    static UpstreamConfig s_prev = {};
    static bool s_hasPrev = false;
    static bool s_wifiOn = false;

    UpstreamConfig cur;
    loadConfig(&cur);

    bool changed = force || !s_hasPrev ||
                   cur.enabled != s_prev.enabled ||
                   strcmp(cur.scope, s_prev.scope) != 0 ||
                   strcmp(cur.host, s_prev.host) != 0 ||
                   cur.port != s_prev.port ||
                   strcmp(cur.user, s_prev.user) != 0 ||
                   strcmp(cur.pass, s_prev.pass) != 0 ||
                   strcmp(cur.backup_host, s_prev.backup_host) != 0 ||
                   cur.backup_port != s_prev.backup_port ||
                   strcmp(cur.backup_user, s_prev.backup_user) != 0 ||
                   strcmp(cur.backup_pass, s_prev.backup_pass) != 0;

    if (!changed) return;

    pthread_mutex_lock(&g_cfgLock);
    g_cfg = cur;
    g_primaryFailStreak = 0;
    g_usingBackup = false;
    g_proxyDead = false;
    g_lastProxyErr[0] = '\0';
    pthread_mutex_unlock(&g_cfgLock);

    bool wantSystem = (cur.enabled && strcmp(cur.scope, "system") == 0 && cur.host[0] != '\0' && cur.port > 0);
    if (wantSystem) {
        startRelay();
        s_wifiOn = applySystemWifiProxy(true);
        NSLog(@"[rol_sysproxy] 🌐 SYSTEM-WIDE PROXY ENABLED (127.0.0.1:%d -> %s:%d, wifi_ok=%d)",
              kLocalRelayPort, cur.host, cur.port, (int)s_wifiOn);
    } else {
        applySystemWifiProxy(false);
        s_wifiOn = false;
        stopRelay();
        NSLog(@"[rol_sysproxy] 🎮 SYSTEM-WIDE PROXY CLEARED (scope=%s, game_enabled=%d)", cur.scope, (int)cur.enabled);
    }

    s_prev = cur;
    s_hasPrev = true;
    writeStatus(cur, s_wifiOn);
}

static bool isUltraSmoothEnabled() {
    const char *paths[] = { kUltraSmoothPrefPath, kUltraSmoothFlagPath };
    for (int i = 0; i < 2; i++) {
        FILE *f = fopen(paths[i], "r");
        if (f) {
            char buf[16] = {0};
            fread(buf, 1, sizeof(buf) - 1, f);
            fclose(f);
            if (buf[0] == '0' || buf[0] == '1') return (buf[0] != '0');
        }
    }
    return true; // Mặc định BẬT tối ưu máy mượt mà
}

static void runDetachedKill(const char *procName) {
    if (!procName || !procName[0]) return;
    posix_spawn_file_actions_t fa;
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addopen(&fa, STDOUT_FILENO, "/dev/null", O_WRONLY, 0);
    posix_spawn_file_actions_addopen(&fa, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
    pid_t pid = 0;
    const char *args[] = { "/usr/bin/killall", "-9", procName, NULL };
    if (posix_spawn(&pid, "/usr/bin/killall", &fa, NULL, (char *const *)args, environ) == 0) {
        int st = 0;
        waitpid(pid, &st, 0);
    } else {
        const char *jbArgs[] = { "/var/jb/usr/bin/killall", "-9", procName, NULL };
        if (posix_spawn(&pid, "/var/jb/usr/bin/killall", &fa, NULL, (char *const *)jbArgs, environ) == 0) {
            int st = 0;
            waitpid(pid, &st, 0);
        }
    }
    posix_spawn_file_actions_destroy(&fa);
}

static bool updateMobilePlistKeys(NSString *domainName, NSDictionary *updates) {
    NSString *path = [NSString stringWithFormat:@"/var/mobile/Library/Preferences/%@.plist", domainName];
    NSMutableDictionary *dict = [NSMutableDictionary dictionaryWithContentsOfFile:path] ?: [NSMutableDictionary dictionary];
    bool changed = false;
    for (NSString *k in updates) {
        id val = updates[k];
        if (![dict[k] isEqual:val]) {
            dict[k] = val;
            changed = true;
        }
    }
    if (changed) {
        NSData *bin = [NSPropertyListSerialization dataWithPropertyList:dict format:NSPropertyListBinaryFormat_v1_0 options:0 error:nil];
        if (bin) {
            [bin writeToFile:path atomically:YES];
            chown(path.UTF8String, 501, 501);
            chmod(path.UTF8String, 0600);
        }
    }
    return changed;
}

static void clearSystemRamNow() {
    // Đóng các app & dịch vụ chạy nền không cần thiết để giải phóng RAM tối đa cho RealmofLegends (đặc biệt máy 2GB iPhone 6s)
    static const char *kKillList[] = {
        "MobileSafari", "AppStore", "Weather", "Maps", "Mail", "MobileNotes",
        "Reminders", "MobileSMS", "Stocks", "News", "Podcasts", "Music",
        "TV", "Photos", "Camera", "Preferences", "Sileo", "Dopamine",
        "TrollStore", "TrollInstallerX", "Spotlight",
        "weatherd", "healthappd", "healthd", "parsecd", "searchd",
        "assistantd", "suggestd", "duetexpertd", "destinationd", "mapspushd",
        "ndoagent", "OTACrashCopier", "wifianalyticsd", "amsengagementd",
        "BlueTool", "BluetoothUIService"
    };
    for (size_t i = 0; i < sizeof(kKillList) / sizeof(kKillList[0]); i++) {
        runDetachedKill(kKillList[i]);
    }
    // Cắt gọn log tạm nếu phình to > 512KB
    const char *logPaths[] = {
        "/private/var/tmp/rol_watchdog.log",
        "/private/var/tmp/rol_sysproxy.log",
        "/private/var/tmp/rol_sysproxy.err"
    };
    for (size_t li = 0; li < 3; li++) {
        struct stat lst = {};
        if (stat(logPaths[li], &lst) == 0 && lst.st_size > 524288) {
            truncate(logPaths[li], 0);
        }
    }
    NSLog(@"[rol_sysproxy] 🧹 Đã dọn RAM hệ thống (tắt app nền & daemon phụ)!");
}

static bool isAutoDimActive() {
    // Kiểm tra file có mtime mới nhất giữa Preferences, /private/var/tmp và Documents bên trong Sandbox của game
    time_t dimMtime = 0;
    NSString *chosen = findNewestFileMatching(
        @[ [NSString stringWithUTF8String:kAutoDimPrefPath], [NSString stringWithUTF8String:kAutoDimFlagPath] ],
        "rol_auto_dim_active",
        &dimMtime
    );
    if (!chosen || dimMtime == 0) return false;
    FILE *f = fopen(chosen.UTF8String, "r");
    if (!f) return false;
    char ch = 0;
    size_t n = fread(&ch, 1, 1, f);
    fclose(f);
    return (n == 1 && ch == '1');
}

static bool s_hwBacklightDimmedByDaemon = false;
static bool s_savedAutoBrightKnown = false;
static bool s_savedAutoBrightWasOn = true;

@interface BrightnessSystemClient : NSObject
- (BOOL)setProperty:(id)property forKey:(NSString *)key;
- (id)copyPropertyForKey:(NSString *)key;
@end

static void syncHardwareBrightnessState(bool inGameNow) {
    bool wantDim = (inGameNow && isAutoDimActive());
    @try {
        static void *bksHandle = NULL;
        static void (*BKSBright)(float, int) = NULL;
        static void (*BKSBrightImplicit)(float, int) = NULL;
        static CFTypeRef (*BKSTxCreate)(CFAllocatorRef) = NULL;
        static float (*BKSGetBright)(void) = NULL;
        static void (*BKSSetAutoBright)(bool) = NULL;
        static bool (*BKSIsAutoBright)(void) = NULL;
        static void *cbHandle = NULL;
        static id cbClient = nil;
        static bool s_inited = false;
        if (!s_inited) {
            s_inited = true;
            bksHandle = dlopen("/System/Library/PrivateFrameworks/BackBoardServices.framework/BackBoardServices", RTLD_LAZY);
            if (bksHandle) {
                BKSBright = (void (*)(float, int))dlsym(bksHandle, "BKSDisplayBrightnessSet");
                BKSBrightImplicit = (void (*)(float, int))dlsym(bksHandle, "BKSDisplayBrightnessSetWithImplicitTransaction");
                BKSTxCreate = (CFTypeRef (*)(CFAllocatorRef))dlsym(bksHandle, "BKSDisplayBrightnessTransactionCreate");
                BKSGetBright = (float (*)(void))dlsym(bksHandle, "BKSDisplayBrightnessGetCurrent");
                BKSSetAutoBright = (void (*)(bool))dlsym(bksHandle, "BKSDisplayBrightnessSetAutoBrightnessEnabled");
                BKSIsAutoBright = (bool (*)(void))dlsym(bksHandle, "BKSDisplayBrightnessIsAutoBrightnessEnabled");
            }
            cbHandle = dlopen("/System/Library/PrivateFrameworks/CoreBrightness.framework/CoreBrightness", RTLD_LAZY);
            if (cbHandle) {
                Class bscCls = NSClassFromString(@"BrightnessSystemClient");
                if (bscCls) {
                    cbClient = [[bscCls alloc] init];
                }
            }
        }
        auto applyLevel = ^(float lvl) {
            if (BKSBrightImplicit) {
                BKSBrightImplicit(lvl, 1);
            }
            if (BKSBright) {
                CFTypeRef tx = BKSTxCreate ? BKSTxCreate(kCFAllocatorDefault) : NULL;
                BKSBright(lvl, 1);
                if (tx) CFRelease(tx);
            }
            if (cbClient) {
                @try {
                    // Giữ DisplayBrightnessFactor = 1.0 để tránh nhân đôi làm tắt hẳn đèn nền (đen xì)
                    [cbClient setProperty:@(1.0f) forKey:@"DisplayBrightnessFactor"];
                    [cbClient setProperty:@(lvl) forKey:@"DisplayBrightness"];
                } @catch (id ex) {}
            }
        };

        if (wantDim) {
            const float kDimLevel = 0.045f; // Dim mờ mờ (~4.5%) vừa nhìn thấy nhân vật, không đen xì màn hình
            float curHw = BKSGetBright ? BKSGetBright() : (s_hwBacklightDimmedByDaemon ? kDimLevel : 0.5f);
            if (!s_hwBacklightDimmedByDaemon || curHw > 0.07f || curHw < 0.02f) {
                if (!s_hwBacklightDimmedByDaemon) {
                    if (BKSIsAutoBright) {
                        s_savedAutoBrightWasOn = BKSIsAutoBright();
                        s_savedAutoBrightKnown = true;
                    } else if (cbClient) {
                        id v = [cbClient copyPropertyForKey:@"DisplayBrightnessAuto"];
                        if ([v respondsToSelector:@selector(boolValue)]) {
                            s_savedAutoBrightWasOn = [v boolValue];
                            s_savedAutoBrightKnown = true;
                        }
                    }
                }
                if (BKSSetAutoBright) BKSSetAutoBright(false);
                if (cbClient) {
                    @try { [cbClient setProperty:@(NO) forKey:@"DisplayBrightnessAuto"]; } @catch (id ex) {}
                }
                applyLevel(kDimLevel);
                bool firstDim = !s_hwBacklightDimmedByDaemon;
                s_hwBacklightDimmedByDaemon = true;
                if (firstDim) {
                    float afterHw = BKSGetBright ? BKSGetBright() : -1.0f;
                    NSLog(@"[rol_sysproxy] Dimmed HW brightness to %.3f (before=%.3f after=%.3f)", kDimLevel, curHw, afterHw);
                }
            }
        } else if (s_hwBacklightDimmedByDaemon) {
            // Khôi phục đèn nền phần cứng ngay khi người dùng chạm tay / tạm dừng Auto / game văng ra ngoài
            applyLevel(0.45f);
            if (s_savedAutoBrightKnown && s_savedAutoBrightWasOn) {
                if (BKSSetAutoBright) BKSSetAutoBright(true);
                if (cbClient) {
                    @try { [cbClient setProperty:@(YES) forKey:@"DisplayBrightnessAuto"]; } @catch (id ex) {}
                }
            }
            s_hwBacklightDimmedByDaemon = false;
            NSLog(@"[rol_sysproxy] Restored HW brightness to 0.45");
        }
    } @catch (id ex) {}
}

static void ensureSharedTmpFilesReady() {
    const char *sharedFiles[] = {
        kInGameTmpPath,
        "/private/var/tmp/rol_heartbeat",
        kAutoDimFlagPath,
        kUltraSmoothFlagPath
    };
    for (size_t i = 0; i < sizeof(sharedFiles) / sizeof(sharedFiles[0]); i++) {
        int fd = open(sharedFiles[i], O_CREAT | O_RDWR, 0666);
        if (fd >= 0) close(fd);
        chmod(sharedFiles[i], 0666);
    }
}

static void optimizeDeviceForSmoothGaming(bool purgeRam) {
    if (!isUltraSmoothEnabled()) return;
    @autoreleasepool {
        // 1. Tắt Bluetooth (Radio OFF) ĐÚNG 1 LẦN khi khởi động daemon (không spin CFRunLoop lặp lại mỗi 10 phút)
        static bool s_btDisabledOnce = false;
        if (!s_btDisabledOnce) {
            s_btDisabledOnce = true;
            @try {
                dlopen("/System/Library/PrivateFrameworks/BluetoothManager.framework/BluetoothManager", RTLD_LAZY);
                Class btCls = NSClassFromString(@"BluetoothManager");
                if (btCls && [btCls respondsToSelector:@selector(sharedInstance)]) {
                    id btMgr = ((id (*)(id, SEL))objc_msgSend)(btCls, @selector(sharedInstance));
                    if (btMgr) {
                        if ([btMgr respondsToSelector:@selector(setPowered:)]) {
                            ((void (*)(id, SEL, BOOL))objc_msgSend)(btMgr, @selector(setPowered:), NO);
                        }
                        if ([btMgr respondsToSelector:@selector(setEnabled:)]) {
                            ((void (*)(id, SEL, BOOL))objc_msgSend)(btMgr, @selector(setEnabled:), NO);
                        }
                        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.10, false);
                    }
                }
            } @catch (id ex) {}
        }

        // 2. Tắt hiệu ứng làm tốn RAM & nóng máy + Tắt Auto-Brightness iOS.
        // QUAN TRỌNG: CHỈ gọi notify_post KHI giá trị plist thực sự thay đổi (tránh buộc SpringBoard/backboardd/UIKit
        // dựng lại cây shader tương phản toàn hệ thống mỗi 10 phút gây đơ máy 2GB!)
        bool accChanged = updateMobilePlistKeys(@"com.apple.Accessibility", @{
            @"ReduceMotionEnabled": @YES,
            @"EnhancedBackgroundContrastEnabled": @YES,
            @"DarkenSystemColors": @YES,
            @"PreferCrossFadeTransitions": @YES
        });
        updateMobilePlistKeys(@"com.apple.backboardd", @{
            @"BKEnableALS": @NO
        });
        if (accChanged) {
            notify_post("com.apple.accessibility.reduce.motion.status");
            notify_post("com.apple.accessibility.enhance.background.contrast.status");
        }

        // 3. Đồng bộ đèn nền phần cứng theo đúng trạng thái thực (tự khôi phục 45% khi tắt AutoDim hoặc thoát game)
        syncHardwareBrightnessState(isGameLoggedInNow(NULL));

        if (purgeRam) {
            clearSystemRamNow();
            NSLog(@"[rol_sysproxy] ❄️ Đã tối ưu & dọn RAM hệ thống (AutoDim=%d)!", s_hwBacklightDimmedByDaemon ? 1 : 0);
        }
    }
}

int main(int argc, char *argv[]) {
    signal(SIGPIPE, SIG_IGN);
    @autoreleasepool {
        if (argc > 1 && strcmp(argv[1], "--apply") == 0) {
            reconcileNow(true);
            return 0;
        }
        if (argc > 1 && strcmp(argv[1], "--clear") == 0) {
            applySystemWifiProxy(false);
            return 0;
        }
        if (argc > 1 && strcmp(argv[1], "--optimize-device") == 0) {
            optimizeDeviceForSmoothGaming(true);
            return 0;
        }
        if (argc > 1 && strcmp(argv[1], "--clear-ram") == 0) {
            optimizeDeviceForSmoothGaming(true);
            return 0;
        }

        NSLog(@"[rol_sysproxy] Starting daemon...");
        ensureSharedTmpFilesReady();
        reconcileNow(true);
        optimizeDeviceForSmoothGaming(true);

        time_t lastMtimeTmp = 0, lastMtimePref = 0, lastMtimeContainer = 0, lastMtimeSig = 0, lastMtimeDim = 0, lastMtimeDimPref = 0;
        bool lastInGameState = isGameLoggedInNow(&lastMtimeSig);
        int tick = 0;
        while (true) {
            @autoreleasepool {
                struct stat st1 = {}, st2 = {}, stRam = {}, stRamPref = {}, stDim = {}, stDimPref = {};
                if (stat(kClearRamReqPath, &stRam) == 0 || stat(kClearRamPrefPath, &stRamPref) == 0) {
                    unlink(kClearRamReqPath);
                    unlink(kClearRamPrefPath);
                    optimizeDeviceForSmoothGaming(true);
                }
                time_t curSigMtime = 0;
                bool curInGame = isGameLoggedInNow(&curSigMtime);
                bool dimChanged = false;
                if (stat(kAutoDimFlagPath, &stDim) == 0 && stDim.st_mtime != lastMtimeDim) {
                    lastMtimeDim = stDim.st_mtime;
                    dimChanged = true;
                }
                if (stat(kAutoDimPrefPath, &stDimPref) == 0 && stDimPref.st_mtime != lastMtimeDimPref) {
                    lastMtimeDimPref = stDimPref.st_mtime;
                    dimChanged = true;
                }
                (void)dimChanged;
                syncHardwareBrightnessState(curInGame);
                time_t curContainerMtime = 0;
                findNewestFileMatching(@[], "rol_proxy_settings.json", &curContainerMtime);
                bool c1 = (stat(kProxyConfigPath, &st1) == 0 && st1.st_mtime != lastMtimeTmp);
                bool c2 = (stat(kProxyPrefPath, &st2) == 0 && st2.st_mtime != lastMtimePref);
                bool c3 = (curContainerMtime > 0 && curContainerMtime != lastMtimeContainer);
                bool c4 = (curInGame != lastInGameState);
                if (c1 || c2 || c3 || c4) {
                    if (st1.st_mtime) lastMtimeTmp = st1.st_mtime;
                    if (st2.st_mtime) lastMtimePref = st2.st_mtime;
                    if (curContainerMtime) lastMtimeContainer = curContainerMtime;
                    if (curSigMtime) lastMtimeSig = curSigMtime;
                    lastInGameState = curInGame;
                    reconcileNow(false);
                } else if (++tick % 10 == 0) {
                    // Refresh LAN IP & status periodically, and re-verify Wi-Fi proxy (idempotent: zero configd write if unchanged!)
                    UpstreamConfig cur;
                    loadConfig(&cur);
                    bool wantSystem = (cur.enabled && strcmp(cur.scope, "system") == 0 && cur.host[0] != '\0' && cur.port > 0);
                    if (wantSystem && (tick % 30 == 0)) {
                        applySystemWifiProxy(true);
                    }
                    if (tick % 600 == 0) {
                        optimizeDeviceForSmoothGaming(false);
                    }
                    writeStatus(cur, wantSystem && g_relayRunning);
                }
            }
            sleep(1);
        }
    }
    return 0;
}
