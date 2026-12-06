// ==============================================================================
// ROLControl.app - External Native iOS Control UI for ROL AutoPlay
// 1. Proxy Mode Switcher:
//    - Tắt Proxy ("off")
//    - Toàn bộ máy để Login ("system" -> Wi-Fi Proxy via 127.0.0.1:10808 w/ LAN bypass)
//    - Chỉ cho Game sau Login ("game" -> Game POSIX SOCKS5 hook only, Cluster LAN OK)
// 2. SOCKS5 Proxy Configuration + Quick Paste (host:port:user:pass) + IP Checker
// 3. Auto-Relaunch & Auto-Relogin Watchdog Toggle (thoát game tự mở lại & đăng nhập)
// 4. Quick Launch Realm of Legends
// ==============================================================================

#import <UIKit/UIKit.h>
#import <ifaddrs.h>
#import <arpa/inet.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <netinet/in.h>
#import <netdb.h>
#import <unistd.h>
#import <objc/runtime.h>
#import <objc/message.h>

#import <dlfcn.h>

static NSString *const kTmpProxyPath   = @"/private/var/tmp/rol_proxy_settings.json";
static NSString *const kPrefProxyPath  = @"/var/mobile/Library/Preferences/rol_proxy_settings.json";
static NSString *const kSysStatusPath  = @"/private/var/tmp/rol_sysproxy_status.json";
static NSString *const kProxyHealthPath= @"/private/var/tmp/rol_proxy_health.json";
static NSString *const kLiveStatsPath  = @"/private/var/tmp/rol_live_stats.json";
static NSString *const kTmpReloginPath = @"/private/var/tmp/rol_relogin.conf";
static NSString *const kPrefReloginPath= @"/var/mobile/Library/Preferences/rol_relogin.conf";
static NSString *const kWatchdogFlag   = @"/private/var/tmp/rol_watchdog_enabled";
static NSString *const kTmpDeviceIdPath   = @"/private/var/tmp/rol_device_id.conf";
static NSString *const kPrefDeviceIdPath  = @"/var/mobile/Library/Preferences/rol_device_id.conf";
static NSString *const kTmpDeviceNamePath = @"/private/var/tmp/rol_device_name.conf";
static NSString *const kPrefDeviceNamePath= @"/var/mobile/Library/Preferences/rol_device_name.conf";
static NSString *const kTmpDeviceProfPath = @"/private/var/tmp/rol_device_profile.json";
static NSString *const kPrefDeviceProfPath= @"/var/mobile/Library/Preferences/rol_device_profile.json";
static NSString *const kWipeFlagPath      = @"/private/var/tmp/rol_wipe_requested";
static NSString *const kTmpQuestTradePath = @"/private/var/tmp/rol_quest_trade.json";
static NSString *const kPrefQuestTradePath= @"/var/mobile/Library/Preferences/rol_quest_trade.json";

static NSString *findGameDataContainerPath() {
    NSString *base = @"/var/mobile/Containers/Data/Application";
    NSFileManager *fm = [NSFileManager defaultManager];
    NSError *err = nil;
    NSArray *dirs = [fm contentsOfDirectoryAtPath:base error:&err];
    if (!dirs) return nil;
    for (NSString *uuid in dirs) {
        NSString *metaPath = [base stringByAppendingPathComponent:[uuid stringByAppendingPathComponent:@".com.apple.mobile_container_manager.metadata.plist"]];
        if ([fm fileExistsAtPath:metaPath]) {
            NSDictionary *dict = [NSDictionary dictionaryWithContentsOfFile:metaPath];
            if (dict && [dict[@"MCMMetadataIdentifier"] isEqualToString:@"app.realmoflegends.game"]) {
                return [base stringByAppendingPathComponent:uuid];
            }
        }
    }
    return nil;
}

static NSDictionary *generateRandomDeviceProfileDict(NSString *forcedDeviceId) {
    NSArray *hwTable = @[
        @{ @"machine": @"iPhone11,2", @"hw_model": @"D321AP", @"name": @"iPhone XS",          @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A12 GPU",     @"sw": @1125, @"sh": @2436, @"scale": @3.0, @"dpi": @458, @"hz": @60,  @"cpufam": @0x07d34b9fU, @"l1i": @131072, @"l1d": @131072, @"l2": @8388608,  @"min_os": @15, @"disks": @[@64, @256] },
        @{ @"machine": @"iPhone11,8", @"hw_model": @"N841AP", @"name": @"iPhone XR",          @"cpu": @6, @"ram_mb": @3072, @"gpu": @"Apple A12 GPU",     @"sw": @828,  @"sh": @1792, @"scale": @2.0, @"dpi": @326, @"hz": @60,  @"cpufam": @0x07d34b9fU, @"l1i": @131072, @"l1d": @131072, @"l2": @8388608,  @"min_os": @15, @"disks": @[@64, @128] },
        @{ @"machine": @"iPhone12,1", @"hw_model": @"N104AP", @"name": @"iPhone 11",          @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A13 GPU",     @"sw": @828,  @"sh": @1792, @"scale": @2.0, @"dpi": @326, @"hz": @60,  @"cpufam": @0x462504d2U, @"l1i": @196608, @"l1d": @131072, @"l2": @8388608,  @"min_os": @15, @"disks": @[@64, @128, @256] },
        @{ @"machine": @"iPhone12,5", @"hw_model": @"D431AP", @"name": @"iPhone 11 Pro",      @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A13 GPU",     @"sw": @1125, @"sh": @2436, @"scale": @3.0, @"dpi": @458, @"hz": @60,  @"cpufam": @0x462504d2U, @"l1i": @196608, @"l1d": @131072, @"l2": @8388608,  @"min_os": @15, @"disks": @[@64, @256] },
        @{ @"machine": @"iPhone12,8", @"hw_model": @"D79AP",  @"name": @"iPhone SE",          @"cpu": @6, @"ram_mb": @3072, @"gpu": @"Apple A13 GPU",     @"sw": @750,  @"sh": @1334, @"scale": @2.0, @"dpi": @326, @"hz": @60,  @"cpufam": @0x462504d2U, @"l1i": @196608, @"l1d": @131072, @"l2": @8388608,  @"min_os": @15, @"disks": @[@64, @128] },
        @{ @"machine": @"iPhone13,2", @"hw_model": @"D53gAP", @"name": @"iPhone 12",          @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A14 GPU",     @"sw": @1170, @"sh": @2532, @"scale": @3.0, @"dpi": @460, @"hz": @60,  @"cpufam": @0x1b588bb3U, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@64, @128, @256] },
        @{ @"machine": @"iPhone13,4", @"hw_model": @"D54pAP", @"name": @"iPhone 12 Pro",      @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A14 GPU",     @"sw": @1170, @"sh": @2532, @"scale": @3.0, @"dpi": @460, @"hz": @60,  @"cpufam": @0x1b588bb3U, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone14,4", @"hw_model": @"D16AP",  @"name": @"iPhone 13 mini",     @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A15 GPU",     @"sw": @1080, @"sh": @2340, @"scale": @3.0, @"dpi": @476, @"hz": @60,  @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone14,5", @"hw_model": @"D17AP",  @"name": @"iPhone 13",          @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A15 GPU",     @"sw": @1170, @"sh": @2532, @"scale": @3.0, @"dpi": @460, @"hz": @60,  @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone14,2", @"hw_model": @"D63AP",  @"name": @"iPhone 13 Pro",      @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A15 GPU",     @"sw": @1170, @"sh": @2532, @"scale": @3.0, @"dpi": @460, @"hz": @120, @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@128, @256, @512] },
        @{ @"machine": @"iPhone14,6", @"hw_model": @"D49AP",  @"name": @"iPhone SE",          @"cpu": @6, @"ram_mb": @4096, @"gpu": @"Apple A15 GPU",     @"sw": @750,  @"sh": @1334, @"scale": @2.0, @"dpi": @326, @"hz": @60,  @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @15, @"disks": @[@64, @128] },
        @{ @"machine": @"iPhone14,7", @"hw_model": @"D27AP",  @"name": @"iPhone 14",          @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A15 GPU",     @"sw": @1170, @"sh": @2532, @"scale": @3.0, @"dpi": @460, @"hz": @60,  @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @16, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone14,8", @"hw_model": @"D28AP",  @"name": @"iPhone 14 Plus",     @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A15 GPU",     @"sw": @1284, @"sh": @2778, @"scale": @3.0, @"dpi": @458, @"hz": @60,  @"cpufam": @0xda33d83dU, @"l1i": @196608, @"l1d": @131072, @"l2": @12582912, @"min_os": @16, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone15,2", @"hw_model": @"D73AP",  @"name": @"iPhone 14 Pro",      @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A16 GPU",     @"sw": @1179, @"sh": @2556, @"scale": @3.0, @"dpi": @460, @"hz": @120, @"cpufam": @0x8765edeaU, @"l1i": @196608, @"l1d": @131072, @"l2": @16777216, @"min_os": @16, @"disks": @[@128, @256, @512] },
        @{ @"machine": @"iPhone15,3", @"hw_model": @"D74AP",  @"name": @"iPhone 14 Pro Max",  @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A16 GPU",     @"sw": @1290, @"sh": @2796, @"scale": @3.0, @"dpi": @460, @"hz": @120, @"cpufam": @0x8765edeaU, @"l1i": @196608, @"l1d": @131072, @"l2": @16777216, @"min_os": @16, @"disks": @[@128, @256, @512] },
        @{ @"machine": @"iPhone15,4", @"hw_model": @"D37AP",  @"name": @"iPhone 15",          @"cpu": @6, @"ram_mb": @6144, @"gpu": @"Apple A16 GPU",     @"sw": @1179, @"sh": @2556, @"scale": @3.0, @"dpi": @460, @"hz": @60,  @"cpufam": @0x8765edeaU, @"l1i": @196608, @"l1d": @131072, @"l2": @16777216, @"min_os": @17, @"disks": @[@128, @256] },
        @{ @"machine": @"iPhone16,1", @"hw_model": @"D83AP",  @"name": @"iPhone 15 Pro",      @"cpu": @6, @"ram_mb": @8192, @"gpu": @"Apple A17 Pro GPU", @"sw": @1179, @"sh": @2556, @"scale": @3.0, @"dpi": @460, @"hz": @120, @"cpufam": @0x2876f5b5U, @"l1i": @196608, @"l1d": @131072, @"l2": @16777216, @"min_os": @17, @"disks": @[@128, @256, @512] },
        @{ @"machine": @"iPhone16,2", @"hw_model": @"D84AP",  @"name": @"iPhone 15 Pro Max",  @"cpu": @6, @"ram_mb": @8192, @"gpu": @"Apple A17 Pro GPU", @"sw": @1290, @"sh": @2796, @"scale": @3.0, @"dpi": @460, @"hz": @120, @"cpufam": @0x2876f5b5U, @"l1i": @196608, @"l1d": @131072, @"l2": @16777216, @"min_os": @17, @"disks": @[@256, @512] }
    ];
    NSArray *osTable = @[
        @{ @"ver": @"15.6.1", @"build": @"19G82",  @"krel": @"21.6.0", @"major": @15 },
        @{ @"ver": @"15.7.1", @"build": @"19H117", @"krel": @"21.6.0", @"major": @15 },
        @{ @"ver": @"15.8.2", @"build": @"19H384", @"krel": @"21.6.0", @"major": @15 },
        @{ @"ver": @"15.8.3", @"build": @"19H386", @"krel": @"21.6.0", @"major": @15 },
        @{ @"ver": @"16.1.2", @"build": @"20B110", @"krel": @"22.1.0", @"major": @16 },
        @{ @"ver": @"16.3.1", @"build": @"20D67",  @"krel": @"22.3.0", @"major": @16 },
        @{ @"ver": @"16.5.1", @"build": @"20F75",  @"krel": @"22.5.0", @"major": @16 },
        @{ @"ver": @"16.7.2", @"build": @"20H115", @"krel": @"22.6.0", @"major": @16 },
        @{ @"ver": @"17.2.1", @"build": @"21C66",  @"krel": @"23.2.0", @"major": @17 },
        @{ @"ver": @"17.4.1", @"build": @"21E236", @"krel": @"23.4.0", @"major": @17 },
        @{ @"ver": @"17.5.1", @"build": @"21F90",  @"krel": @"23.5.0", @"major": @17 },
        @{ @"ver": @"17.6.1", @"build": @"21G93",  @"krel": @"23.6.0", @"major": @17 },
        @{ @"ver": @"18.0.1", @"build": @"22A3370",@"krel": @"24.0.0", @"major": @18 },
        @{ @"ver": @"18.1.1", @"build": @"22B91",  @"krel": @"24.1.0", @"major": @18 }
    ];
    NSArray *locales = @[@"vi_VN", @"en_US", @"en_VN", @"en_GB"];
    NSArray *timezones = @[@"Asia/Ho_Chi_Minh", @"Asia/Bangkok", @"Asia/Singapore"];
    NSDictionary *hw = hwTable[arc4random_uniform((uint32_t)hwTable.count)];
    int minOs = [hw[@"min_os"] intValue];
    NSMutableArray *compatOs = [NSMutableArray array];
    for (NSDictionary *o in osTable) {
        if ([o[@"major"] intValue] >= minOs) [compatOs addObject:o];
    }
    NSDictionary *os = compatOs.count > 0
        ? compatOs[arc4random_uniform((uint32_t)compatOs.count)]
        : osTable.lastObject;
    NSString *devId = (forcedDeviceId && forcedDeviceId.length >= 16)
        ? [[forcedDeviceId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] uppercaseString]
        : [[[NSUUID UUID] UUIDString] uppercaseString];
    NSString *idfa = [[[NSUUID UUID] UUIDString] uppercaseString];
    NSArray *nameSuffixes = @[@"", @" (2)", @" (3)", @" (Personal)", @""];
    NSString *suffix = nameSuffixes[arc4random_uniform((uint32_t)nameSuffixes.count)];
    NSString *devName = [NSString stringWithFormat:@"%@%@", hw[@"name"], suffix];
    NSString *hostSlug = [[NSString stringWithFormat:@"iPhone-%04X", arc4random_uniform(0xFFFF)] lowercaseString];
    int ramMb = [hw[@"ram_mb"] intValue];
    NSArray *diskChoices = hw[@"disks"] ?: @[@128, @256];
    int diskGb = [diskChoices[arc4random_uniform((uint32_t)diskChoices.count)] intValue];
    float batLevel = (float)(52 + arc4random_uniform(44)) / 100.0f;
    int bootOff = -(1800 + (int)arc4random_uniform(172800));

    return @{
        @"device_id": devId,
        @"idfa": idfa,
        @"device_name": devName,
        @"machine": hw[@"machine"],
        @"hw_model": hw[@"hw_model"],
        @"model": @"iPhone",
        @"os_version": os[@"ver"],
        @"os_build": os[@"build"],
        @"os_release": os[@"krel"],
        @"host_name": hostSlug,
        @"cpu_count": hw[@"cpu"],
        @"ram_mb": @(ramMb),
        @"mem_bytes": @((unsigned long long)ramMb * 1024ULL * 1024ULL),
        @"disk_gb": @(diskGb),
        @"gpu_name": hw[@"gpu"],
        @"screen_w": hw[@"sw"],
        @"screen_h": hw[@"sh"],
        @"screen_scale": hw[@"scale"],
        @"screen_dpi": hw[@"dpi"],
        @"screen_hz": hw[@"hz"],
        @"cpu_family": hw[@"cpufam"],
        @"l1i_cache": hw[@"l1i"],
        @"l1d_cache": hw[@"l1d"],
        @"l2_cache": hw[@"l2"],
        @"boot_offset_sec": @(bootOff),
        @"locale": locales[arc4random_uniform((uint32_t)locales.count)],
        @"timezone": timezones[arc4random_uniform((uint32_t)timezones.count)],
        @"battery_level": @(batLevel),
        @"updated": @((long)[[NSDate date] timeIntervalSince1970])
    };
}

static NSDictionary *readCurrentDeviceProfile() {
    NSData *d = [NSData dataWithContentsOfFile:kTmpDeviceProfPath];
    if (!d) d = [NSData dataWithContentsOfFile:kPrefDeviceProfPath];
    if (!d) {
        NSString *container = findGameDataContainerPath();
        if (container) {
            d = [NSData dataWithContentsOfFile:[container stringByAppendingPathComponent:@"Documents/rol_device_profile.json"]];
        }
    }
    if (d) {
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil];
        if ([dict isKindOfClass:[NSDictionary class]] && dict[@"device_id"]) {
            return dict;
        }
    }
    return nil;
}

static void saveDeviceProfileEverywhere(NSDictionary *profile) {
    if (!profile) return;
    NSString *devId = profile[@"device_id"] ?: @"";
    NSString *devName = profile[@"device_name"] ?: @"iPhone";
    if (devId.length >= 16) {
        [devId writeToFile:kTmpDeviceIdPath atomically:NO encoding:NSUTF8StringEncoding error:nil];
        chmod(kTmpDeviceIdPath.UTF8String, 0666);
        [devId writeToFile:kPrefDeviceIdPath atomically:NO encoding:NSUTF8StringEncoding error:nil];
        chmod(kPrefDeviceIdPath.UTF8String, 0666);
    }
    [devName writeToFile:kTmpDeviceNamePath atomically:NO encoding:NSUTF8StringEncoding error:nil];
    chmod(kTmpDeviceNamePath.UTF8String, 0666);
    [devName writeToFile:kPrefDeviceNamePath atomically:NO encoding:NSUTF8StringEncoding error:nil];
    chmod(kPrefDeviceNamePath.UTF8String, 0666);

    NSData *json = [NSJSONSerialization dataWithJSONObject:profile options:NSJSONWritingPrettyPrinted error:nil];
    if (json) {
        [json writeToFile:kTmpDeviceProfPath atomically:NO];
        chmod(kTmpDeviceProfPath.UTF8String, 0666);
        [json writeToFile:kPrefDeviceProfPath atomically:NO];
        chmod(kPrefDeviceProfPath.UTF8String, 0666);
    }

    NSString *container = findGameDataContainerPath();
    if (container) {
        NSString *docsDir = [container stringByAppendingPathComponent:@"Documents"];
        [[NSFileManager defaultManager] createDirectoryAtPath:docsDir withIntermediateDirectories:YES attributes:nil error:nil];
        if (devId.length >= 16) {
            NSString *docId = [docsDir stringByAppendingPathComponent:@"rol_device_id.conf"];
            [devId writeToFile:docId atomically:NO encoding:NSUTF8StringEncoding error:nil];
            chmod(docId.UTF8String, 0666);
        }
        NSString *docName = [docsDir stringByAppendingPathComponent:@"rol_device_name.conf"];
        [devName writeToFile:docName atomically:NO encoding:NSUTF8StringEncoding error:nil];
        chmod(docName.UTF8String, 0666);
        if (json) {
            NSString *docProf = [docsDir stringByAppendingPathComponent:@"rol_device_profile.json"];
            [json writeToFile:docProf atomically:NO];
            chmod(docProf.UTF8String, 0666);
        }
    }
}

static NSString *readCurrentDeviceId() {
    NSDictionary *prof = readCurrentDeviceProfile();
    if (prof && [prof[@"device_id"] isKindOfClass:[NSString class]] && [prof[@"device_id"] length] >= 16) {
        return [prof[@"device_id"] uppercaseString];
    }
    NSString *idStr = [NSString stringWithContentsOfFile:kTmpDeviceIdPath encoding:NSUTF8StringEncoding error:nil];
    if (!idStr) idStr = [NSString stringWithContentsOfFile:kPrefDeviceIdPath encoding:NSUTF8StringEncoding error:nil];
    if (idStr) {
        idStr = [idStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (idStr.length >= 16) return [idStr uppercaseString];
    }
    NSString *container = findGameDataContainerPath();
    if (container) {
        NSString *docId = [container stringByAppendingPathComponent:@"Documents/rol_device_id.conf"];
        idStr = [NSString stringWithContentsOfFile:docId encoding:NSUTF8StringEncoding error:nil];
        if (idStr) {
            idStr = [idStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
            if (idStr.length >= 16) return [idStr uppercaseString];
        }
    }
    return @"";
}

static void saveDeviceIdEverywhere(NSString *newId) {
    if (!newId || newId.length < 16) return;
    NSMutableDictionary *prof = [(readCurrentDeviceProfile() ?: generateRandomDeviceProfileDict(newId)) mutableCopy];
    prof[@"device_id"] = [[newId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] uppercaseString];
    prof[@"updated"] = @((long)[[NSDate date] timeIntervalSince1970]);
    saveDeviceProfileEverywhere(prof);
}

static NSDictionary *clearAllGameData() {
    // 1. Tắt game nếu đang chạy
    int (*sys_func)(const char *) = (int (*)(const char *))dlsym(RTLD_DEFAULT, "system");
    if (sys_func) {
        sys_func("killall -9 RealmofLegends 2>/dev/null");
        usleep(200000);
    }

    // 2. Tìm container game và dọn sạch toàn bộ session/auth/cache game nhưng giữ lại file cấu hình rol_*
    NSString *container = findGameDataContainerPath();
    NSFileManager *fm = [NSFileManager defaultManager];
    if (container) {
        NSArray *subDirs = @[@"Documents", @"Library/Caches", @"Library/WebKit", @"Library/Cookies", @"Library/HTTPStorages", @"Library/SplashBoard", @"Library/Saved Application State", @"tmp"];
        for (NSString *sub in subDirs) {
            NSString *target = [container stringByAppendingPathComponent:sub];
            NSArray *items = [fm contentsOfDirectoryAtPath:target error:nil];
            for (NSString *item in items) {
                if ([sub isEqualToString:@"Documents"] && [item hasPrefix:@"rol_"]) continue;
                NSString *p = [target stringByAppendingPathComponent:item];
                [fm removeItemAtPath:p error:nil];
            }
        }
        NSString *prefsDir = [container stringByAppendingPathComponent:@"Library/Preferences"];
        NSArray *prefItems = [fm contentsOfDirectoryAtPath:prefsDir error:nil];
        for (NSString *item in prefItems) {
            if ([item hasPrefix:@"rol_"]) continue;
            NSString *p = [prefsDir stringByAppendingPathComponent:item];
            if ([item isEqualToString:@"app.realmoflegends.game.plist"]) {
                NSDictionary *oldPlist = [NSDictionary dictionaryWithContentsOfFile:p];
                if (oldPlist) {
                    NSMutableDictionary *kept = [NSMutableDictionary dictionary];
                    for (NSString *k in oldPlist.allKeys) {
                        if ([k hasPrefix:@"ROL_"] || [k hasPrefix:@"rol_"]) {
                            kept[k] = oldPlist[k];
                        }
                    }
                    [kept writeToFile:p atomically:NO];
                    chmod(p.UTF8String, 0644);
                    continue;
                }
            }
            [fm removeItemAtPath:p error:nil];
        }
    }

    // 3. Xoá snapshot tạm & gắn cờ wipe để %ctor dọn tiếp Keychain + WebKit khi game mở lại
    [fm removeItemAtPath:@"/private/var/tmp/rol_in_game" error:nil];
    [fm removeItemAtPath:@"/private/var/tmp/rol_heartbeat" error:nil];
    [fm removeItemAtPath:@"/private/var/tmp/rol_debug.log" error:nil];
    [@"1\n" writeToFile:kWipeFlagPath atomically:NO encoding:NSUTF8StringEncoding error:nil];
    chmod(kWipeFlagPath.UTF8String, 0666);

    // 4. Sinh bộ thông số thiết bị hoàn toàn mới (Device ID + IDFA + Model + iOS Version + Device Name)
    NSDictionary *newProfile = generateRandomDeviceProfileDict(nil);
    saveDeviceProfileEverywhere(newProfile);

    return newProfile;
}

static NSString *getDeviceLanIp() {
    NSString *ip = @"Chưa có Wi-Fi";
    struct ifaddrs *ifas = NULL;
    if (getifaddrs(&ifas) == 0) {
        for (struct ifaddrs *ifa = ifas; ifa != NULL; ifa = ifa->ifa_next) {
            if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
            if (strcmp(ifa->ifa_name, "en0") == 0) {
                char buf[INET_ADDRSTRLEN] = {0};
                struct sockaddr_in *sin = (struct sockaddr_in *)ifa->ifa_addr;
                if (inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) {
                    ip = [NSString stringWithUTF8String:buf];
                    break;
                }
            }
        }
        freeifaddrs(ifas);
    }
    return ip;
}

static bool sendAllFd(int fd, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, p + sent, len - sent, 0);
        if (n <= 0) return false;
        sent += (size_t)n;
    }
    return true;
}

static bool recvExactFd(int fd, void *buf, size_t len) {
    uint8_t *p = (uint8_t *)buf;
    size_t got = 0;
    while (got < len) {
        ssize_t n = recv(fd, p + got, len - got, 0);
        if (n <= 0) return false;
        got += (size_t)n;
    }
    return true;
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

    const char *dnsServers[] = { "8.8.8.8", "1.1.1.1", "192.168.31.1" };
    for (int s = 0; s < 3; s++) {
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

static void sanitizeAndSplitProxy(NSString *raw, NSString **outHost, int *outPort, NSString **outUser, NSString **outPass) {
    if (!raw) return;
    NSString *t = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if ([t.lowercaseString hasPrefix:@"socks5://"]) t = [t substringFromIndex:9];
    else if ([t.lowercaseString hasPrefix:@"http://"]) t = [t substringFromIndex:7];

    if ([t containsString:@"@"]) {
        NSArray *atParts = [t componentsSeparatedByString:@"@"];
        if (atParts.count == 2) {
            NSArray *up = [atParts[0] componentsSeparatedByString:@":"];
            NSArray *hp = [atParts[1] componentsSeparatedByString:@":"];
            if (hp.count >= 1 && outHost) *outHost = hp[0];
            if (hp.count >= 2 && outPort) *outPort = [hp[1] intValue];
            if (up.count >= 1 && outUser) *outUser = up[0];
            if (up.count >= 2 && outPass) *outPass = up[1];
            return;
        }
    }

    NSArray *parts = [t componentsSeparatedByString:@":"];
    if (parts.count >= 2) {
        if (outHost) *outHost = parts[0];
        if (outPort) *outPort = [parts[1] intValue];
        if (parts.count >= 3 && outUser) *outUser = parts[2];
        if (parts.count >= 4 && outPass) *outPass = parts[3];
    } else if (parts.count == 1) {
        if (outHost) *outHost = parts[0];
    }
}

// Fetch external IP directly (bypassing any system proxy via raw TCP to api.ipify.org:80)
static NSString *fetchDirectPublicIp() {
    struct addrinfo hints = {}, *res = NULL;
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo("api.ipify.org", "80", &hints, &res) != 0 || !res) {
        // Fallback to direct UDP DNS if system resolver failed
        struct in_addr fbAddr;
        if (!resolveDnsFallback("api.ipify.org", &fbAddr)) return @"Lỗi DNS";
        char fbIp[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &fbAddr, fbIp, sizeof(fbIp));
        if (getaddrinfo(fbIp, "80", &hints, &res) != 0 || !res) return @"Lỗi DNS";
    }
    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd < 0) { freeaddrinfo(res); return @"Lỗi socket"; }
    struct timeval tv = { 6, 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    int one = 1; setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
    if (connect(fd, res->ai_addr, res->ai_addrlen) != 0) {
        close(fd); freeaddrinfo(res); return @"Không kết nối";
    }
    freeaddrinfo(res);
    const char *req = "GET / HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n";
    sendAllFd(fd, req, strlen(req));
    char buf[1024] = {0};
    ssize_t n = recv(fd, buf, sizeof(buf) - 1, 0);
    close(fd);
    if (n <= 0) return @"Timeout";
    char *body = strstr(buf, "\r\n\r\n");
    if (!body) return @"Lỗi phản hồi";
    NSString *ip = [[NSString stringWithUTF8String:body + 4] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return ip.length > 0 ? ip : @"N/A";
}

// Fetch external IP directly through configured SOCKS5 proxy
static NSString *fetchSocks5PublicIp(NSString *inHost, int inPort, NSString *inUser, NSString *inPass) {
    NSString *host = inHost;
    int port = inPort;
    NSString *user = inUser;
    NSString *pass = inPass;
    sanitizeAndSplitProxy(inHost, &host, &port, &user, &pass);

    if (host.length == 0 || port <= 0) return @"Chưa cấu hình";
    struct addrinfo hints = {}, *res = NULL;
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    char pStr[16]; snprintf(pStr, sizeof(pStr), "%d", port);
    if (getaddrinfo(host.UTF8String, pStr, &hints, &res) != 0 || !res) {
        // Fallback to direct UDP DNS if system resolver failed
        struct in_addr fbAddr;
        if (!resolveDnsFallback(host.UTF8String, &fbAddr)) return @"Sai Host Proxy";
        char fbIp[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &fbAddr, fbIp, sizeof(fbIp));
        if (getaddrinfo(fbIp, pStr, &hints, &res) != 0 || !res) return @"Sai Host Proxy";
    }
    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    if (fd < 0) { freeaddrinfo(res); return @"Lỗi socket"; }
    struct timeval tv = { 8, 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    int one = 1; setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
    if (connect(fd, res->ai_addr, res->ai_addrlen) != 0) {
        close(fd); freeaddrinfo(res); return @"Proxy không phản hồi";
    }
    freeaddrinfo(res);

    bool hasAuth = (user.length > 0);
    uint8_t greet[4] = { 0x05, (uint8_t)(hasAuth ? 2 : 1), 0x00, 0x02 };
    uint8_t gRep[2] = {0};
    if (!sendAllFd(fd, greet, hasAuth ? 4 : 3) || !recvExactFd(fd, gRep, 2) || gRep[0] != 0x05) {
        close(fd); return @"Lỗi SOCKS5";
    }
    if (gRep[1] == 0x02) {
        const char *u = user.UTF8String ?: "";
        const char *p = pass.UTF8String ?: "";
        uint8_t ul = (uint8_t)MIN(strlen(u), (size_t)255);
        uint8_t pl = (uint8_t)MIN(strlen(p), (size_t)255);
        uint8_t ab[520]; size_t idx = 0;
        ab[idx++] = 0x01; ab[idx++] = ul; memcpy(ab+idx, u, ul); idx += ul;
        ab[idx++] = pl; memcpy(ab+idx, p, pl); idx += pl;
        uint8_t aRep[2] = {0};
        if (!sendAllFd(fd, ab, idx) || !recvExactFd(fd, aRep, 2) || aRep[1] != 0x00) {
            close(fd); return @"Sai User/Pass Proxy";
        }
    } else if (gRep[1] != 0x00) {
        close(fd); return @"Proxy từ chối";
    }

    const char *tgt = "api.ipify.org";
    uint8_t tlen = (uint8_t)strlen(tgt);
    uint8_t req[64]; size_t rlen = 0;
    req[rlen++] = 0x05; req[rlen++] = 0x01; req[rlen++] = 0x00; req[rlen++] = 0x03;
    req[rlen++] = tlen; memcpy(req+rlen, tgt, tlen); rlen += tlen;
    req[rlen++] = 0x00; req[rlen++] = 80;
    uint8_t rep[4] = {0};
    if (!sendAllFd(fd, req, rlen) || !recvExactFd(fd, rep, 4) || rep[1] != 0x00) {
        close(fd); return @"Proxy CONNECT lỗi";
    }
    if (rep[3] == 0x01) { uint8_t s[6]; recvExactFd(fd, s, 6); }
    else if (rep[3] == 0x03) { uint8_t l=0; recvExactFd(fd, &l, 1); uint8_t s[260]; recvExactFd(fd, s, l+2); }
    else if (rep[3] == 0x04) { uint8_t s[18]; recvExactFd(fd, s, 18); }

    const char *httpReq = "GET / HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n";
    sendAllFd(fd, httpReq, strlen(httpReq));
    char buf[1024] = {0};
    ssize_t n = recv(fd, buf, sizeof(buf) - 1, 0);
    close(fd);
    if (n <= 0) return @"Timeout";
    char *body = strstr(buf, "\r\n\r\n");
    if (!body) return @"Lỗi HTTP";
    NSString *ip = [[NSString stringWithUTF8String:body + 4] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    return ip.length > 0 ? ip : @"N/A";
}

@interface ROLControlViewController : UIViewController <UITextFieldDelegate>
@property (nonatomic, strong) UIScrollView *scrollView;
@property (nonatomic, strong) UILabel *lblFarmHeader;
@property (nonatomic, strong) UILabel *lblFarmRates;
@property (nonatomic, strong) UILabel *lblFarmGearLoot;
@property (nonatomic, strong) UILabel *lblProxyHealthBanner;
@property (nonatomic, strong) UILabel *lblLanIp;
@property (nonatomic, strong) UILabel *lblSysStatus;
@property (nonatomic, strong) UILabel *lblRealIp;
@property (nonatomic, strong) UILabel *lblProxyIp;
@property (nonatomic, strong) UISegmentedControl *segScope;
@property (nonatomic, strong) UILabel *lblScopeHint;
@property (nonatomic, strong) UITextField *tfHost;
@property (nonatomic, strong) UITextField *tfPort;
@property (nonatomic, strong) UITextField *tfUser;
@property (nonatomic, strong) UITextField *tfPass;
@property (nonatomic, strong) UITextField *tfBackupProxy;
@property (nonatomic, strong) UISwitch *swRelogin;
@property (nonatomic, strong) UILabel *lblWatchdogState;
@property (nonatomic, strong) UITextField *tfDeviceId;
@property (nonatomic, strong) UILabel *lblDeviceProfileSummary;
@property (nonatomic, strong) UISwitch *swQuest150;
@property (nonatomic, strong) UISwitch *swAutoTrade;
@property (nonatomic, strong) UITextField *tfTradePartner;
@property (nonatomic, strong) UITextField *tfTradeServer;
@property (nonatomic, strong) UILabel *lblToast;
@property (nonatomic, strong) NSTimer *refreshTimer;
@end

@implementation ROLControlViewController

- (UIStatusBarStyle)preferredStatusBarStyle {
    return UIStatusBarStyleLightContent;
}

- (UIColor *)bgDark { return [UIColor colorWithRed:0.06 green:0.09 blue:0.16 alpha:1.0]; }
- (UIColor *)cardBg { return [UIColor colorWithRed:0.11 green:0.15 blue:0.24 alpha:1.0]; }
- (UIColor *)accentBlue { return [UIColor colorWithRed:0.22 green:0.74 blue:0.97 alpha:1.0]; }
- (UIColor *)accentGreen { return [UIColor colorWithRed:0.13 green:0.77 blue:0.37 alpha:1.0]; }
- (UIColor *)accentAmber { return [UIColor colorWithRed:0.96 green:0.62 blue:0.04 alpha:1.0]; }

- (UIView *)makeCardWithTitle:(NSString *)title width:(CGFloat)w y:(CGFloat)y height:(CGFloat)h {
    UIView *card = [[UIView alloc] initWithFrame:CGRectMake(14, y, w - 28, h)];
    card.backgroundColor = [self cardBg];
    card.layer.cornerRadius = 14;
    card.layer.borderWidth = 1;
    card.layer.borderColor = [UIColor colorWithWhite:1.0 alpha:0.08].CGColor;

    UILabel *lbl = [[UILabel alloc] initWithFrame:CGRectMake(14, 10, w - 56, 22)];
    lbl.text = title;
    lbl.font = [UIFont boldSystemFontOfSize:14];
    lbl.textColor = [self accentBlue];
    [card addSubview:lbl];
    return card;
}

- (UITextField *)makeInput:(NSString *)placeholder frame:(CGRect)f keyboard:(UIKeyboardType)kb secure:(BOOL)sec {
    UITextField *tf = [[UITextField alloc] initWithFrame:f];
    tf.backgroundColor = [UIColor colorWithRed:0.07 green:0.10 blue:0.18 alpha:1.0];
    tf.textColor = [UIColor whiteColor];
    tf.font = [UIFont systemFontOfSize:14];
    tf.layer.cornerRadius = 8;
    tf.layer.borderWidth = 1;
    tf.layer.borderColor = [UIColor colorWithWhite:1.0 alpha:0.15].CGColor;
    tf.leftView = [[UIView alloc] initWithFrame:CGRectMake(0, 0, 10, 10)];
    tf.leftViewMode = UITextFieldViewModeAlways;
    tf.autocorrectionType = UITextAutocorrectionTypeNo;
    tf.autocapitalizationType = UITextAutocapitalizationTypeNone;
    tf.keyboardType = kb;
    tf.secureTextEntry = sec;
    tf.returnKeyType = UIReturnKeyDone;
    tf.delegate = self;
    tf.attributedPlaceholder = [[NSAttributedString alloc] initWithString:placeholder attributes:@{NSForegroundColorAttributeName: [UIColor colorWithWhite:0.55 alpha:1.0]}];
    return tf;
}

- (BOOL)textFieldShouldReturn:(UITextField *)textField {
    [textField resignFirstResponder];
    return YES;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [self bgDark];

    UITapGestureRecognizer *tap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(dismissKeyboard)];
    tap.cancelsTouchesInView = NO;
    [self.view addGestureRecognizer:tap];

    CGFloat w = self.view.bounds.size.width;
    CGFloat h = self.view.bounds.size.height;

    self.scrollView = [[UIScrollView alloc] initWithFrame:CGRectMake(0, 0, w, h)];
    self.scrollView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    self.scrollView.alwaysBounceVertical = YES;
    [self.view addSubview:self.scrollView];

    CGFloat y = 44;
    // Header
    UILabel *hdr = [[UILabel alloc] initWithFrame:CGRectMake(16, y, w - 32, 30)];
    hdr.text = @"🛡️ ROL Proxy & Auto Control";
    hdr.font = [UIFont boldSystemFontOfSize:22];
    hdr.textColor = [UIColor whiteColor];
    [self.scrollView addSubview:hdr];
    y += 32;

    UILabel *sub = [[UILabel alloc] initWithFrame:CGRectMake(16, y, w - 32, 18)];
    sub.text = @"Cấu hình Proxy toàn máy / chỉ game & tự động mở lại game";
    sub.font = [UIFont systemFontOfSize:12];
    sub.textColor = [UIColor colorWithWhite:0.68 alpha:1.0];
    [self.scrollView addSubview:sub];
    y += 28;

    // Toast banner
    self.lblToast = [[UILabel alloc] initWithFrame:CGRectMake(14, y, w - 28, 32)];
    self.lblToast.backgroundColor = [UIColor colorWithRed:0.09 green:0.45 blue:0.25 alpha:0.95];
    self.lblToast.textColor = [UIColor whiteColor];
    self.lblToast.font = [UIFont boldSystemFontOfSize:12];
    self.lblToast.textAlignment = NSTextAlignmentCenter;
    self.lblToast.layer.cornerRadius = 8;
    self.lblToast.clipsToBounds = YES;
    self.lblToast.alpha = 0;
    [self.scrollView addSubview:self.lblToast];

    // CARD 0: Live Farm Efficiency Dashboard (EXP/h, Zen/h, Ngọc, Giáp, Tên, Chết, DeathGuard)
    UIView *c0 = [self makeCardWithTitle:@"📊 HIỆU SUẤT FARM TRỰC TIẾP (LIVE)" width:w y:y height:118];
    CGFloat cw = c0.bounds.size.width;

    self.lblFarmHeader = [[UILabel alloc] initWithFrame:CGRectMake(14, 34, cw - 28, 20)];
    self.lblFarmHeader.font = [UIFont boldSystemFontOfSize:13];
    self.lblFarmHeader.textColor = [UIColor whiteColor];
    self.lblFarmHeader.text = @"⏳ Chưa kết nối game (mở game để xem số liệu live)";
    [c0 addSubview:self.lblFarmHeader];

    self.lblFarmRates = [[UILabel alloc] initWithFrame:CGRectMake(14, 58, cw - 28, 20)];
    self.lblFarmRates.font = [UIFont monospacedSystemFontOfSize:12 weight:UIFontWeightSemibold];
    self.lblFarmRates.textColor = [self accentGreen];
    self.lblFarmRates.text = @"📈 EXP/h: --  |  💰 Zen/h: --";
    [c0 addSubview:self.lblFarmRates];

    self.lblFarmGearLoot = [[UILabel alloc] initWithFrame:CGRectMake(14, 82, cw - 28, 28)];
    self.lblFarmGearLoot.font = [UIFont systemFontOfSize:11.5];
    self.lblFarmGearLoot.textColor = [UIColor colorWithWhite:0.82 alpha:1.0];
    self.lblFarmGearLoot.numberOfLines = 2;
    self.lblFarmGearLoot.text = @"💎 Ngọc: 0 | 🛡️ Giáp: --/5 | 🏹 Tên: -- | 💀 Chết: 0";
    [c0 addSubview:self.lblFarmGearLoot];

    [self.scrollView addSubview:c0];
    y += 130;

    // CARD 1: Live Network & Proxy Status + Instant Dead-Proxy Alert Banner
    UIView *c1 = [self makeCardWithTitle:@"📡 TRẠNG THÁI MẠNG & CẢNH BÁO PROXY" width:w y:y height:174];

    self.lblProxyHealthBanner = [[UILabel alloc] initWithFrame:CGRectMake(14, 34, cw - 28, 30)];
    self.lblProxyHealthBanner.font = [UIFont boldSystemFontOfSize:11.5];
    self.lblProxyHealthBanner.textColor = [UIColor whiteColor];
    self.lblProxyHealthBanner.backgroundColor = [UIColor colorWithRed:0.12 green:0.20 blue:0.32 alpha:1.0];
    self.lblProxyHealthBanner.textAlignment = NSTextAlignmentCenter;
    self.lblProxyHealthBanner.numberOfLines = 2;
    self.lblProxyHealthBanner.layer.cornerRadius = 7;
    self.lblProxyHealthBanner.clipsToBounds = YES;
    self.lblProxyHealthBanner.text = @"🟢 Sức khỏe Proxy: Đang theo dõi...";
    [c1 addSubview:self.lblProxyHealthBanner];

    self.lblLanIp = [[UILabel alloc] initWithFrame:CGRectMake(14, 70, cw - 28, 20)];
    self.lblLanIp.font = [UIFont monospacedSystemFontOfSize:13 weight:UIFontWeightSemibold];
    self.lblLanIp.textColor = [self accentGreen];
    [c1 addSubview:self.lblLanIp];

    self.lblSysStatus = [[UILabel alloc] initWithFrame:CGRectMake(14, 92, cw - 28, 20)];
    self.lblSysStatus.font = [UIFont boldSystemFontOfSize:13];
    self.lblSysStatus.textColor = [UIColor whiteColor];
    [c1 addSubview:self.lblSysStatus];

    self.lblRealIp = [[UILabel alloc] initWithFrame:CGRectMake(14, 118, cw - 120, 18)];
    self.lblRealIp.font = [UIFont systemFontOfSize:12];
    self.lblRealIp.textColor = [UIColor colorWithWhite:0.8 alpha:1.0];
    self.lblRealIp.text = @"IP Thật: --";
    [c1 addSubview:self.lblRealIp];

    self.lblProxyIp = [[UILabel alloc] initWithFrame:CGRectMake(14, 138, cw - 120, 18)];
    self.lblProxyIp.font = [UIFont systemFontOfSize:12];
    self.lblProxyIp.textColor = [self accentAmber];
    self.lblProxyIp.text = @"IP Proxy: --";
    [c1 addSubview:self.lblProxyIp];

    UIButton *btnCheckIp = [UIButton buttonWithType:UIButtonTypeSystem];
    btnCheckIp.frame = CGRectMake(cw - 104, 120, 90, 34);
    btnCheckIp.backgroundColor = [UIColor colorWithRed:0.18 green:0.27 blue:0.42 alpha:1.0];
    [btnCheckIp setTitle:@"🔍 Kiểm IP" forState:UIControlStateNormal];
    [btnCheckIp setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    btnCheckIp.titleLabel.font = [UIFont boldSystemFontOfSize:12];
    btnCheckIp.layer.cornerRadius = 8;
    [btnCheckIp addTarget:self action:@selector(onCheckIps) forControlEvents:UIControlEventTouchUpInside];
    [c1 addSubview:btnCheckIp];

    [self.scrollView addSubview:c1];
    y += 186;

    // CARD 2: Proxy Mode (System-Wide Login vs Game-Only)
    UIView *c2 = [self makeCardWithTitle:@"🌐 CHẾ ĐỘ PROXY (2 LỰA CHỌN)" width:w y:y height:128];
    self.segScope = [[UISegmentedControl alloc] initWithItems:@[@"Tắt", @"Toàn máy (Login)", @"Chỉ Game"]];
    self.segScope.frame = CGRectMake(12, 38, cw - 24, 34);
    if (@available(iOS 13.0, *)) {
        self.segScope.selectedSegmentTintColor = [self accentBlue];
        [self.segScope setTitleTextAttributes:@{NSForegroundColorAttributeName: [UIColor blackColor], NSFontAttributeName: [UIFont boldSystemFontOfSize:12]} forState:UIControlStateSelected];
        [self.segScope setTitleTextAttributes:@{NSForegroundColorAttributeName: [UIColor whiteColor], NSFontAttributeName: [UIFont systemFontOfSize:12]} forState:UIControlStateNormal];
    }
    [self.segScope addTarget:self action:@selector(onScopeChanged:) forControlEvents:UIControlEventValueChanged];
    [c2 addSubview:self.segScope];

    self.lblScopeHint = [[UILabel alloc] initWithFrame:CGRectMake(14, 78, cw - 28, 42)];
    self.lblScopeHint.font = [UIFont systemFontOfSize:11.5];
    self.lblScopeHint.textColor = [UIColor colorWithWhite:0.75 alpha:1.0];
    self.lblScopeHint.numberOfLines = 3;
    [c2 addSubview:self.lblScopeHint];

    [self.scrollView addSubview:c2];
    y += 140;

    // CARD 3: SOCKS5 Credentials + Backup Proxy Failover
    UIView *c3 = [self makeCardWithTitle:@"🔑 CẤU HÌNH SOCKS5 PROXY & DỰ PHÒNG" width:w y:y height:278];

    UIButton *btnPaste = [UIButton buttonWithType:UIButtonTypeSystem];
    btnPaste.frame = CGRectMake(cw - 144, 8, 130, 26);
    btnPaste.backgroundColor = [UIColor colorWithRed:0.20 green:0.32 blue:0.48 alpha:1.0];
    [btnPaste setTitle:@"📋 Dán host:port:u:p" forState:UIControlStateNormal];
    [btnPaste setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    btnPaste.titleLabel.font = [UIFont boldSystemFontOfSize:11];
    btnPaste.layer.cornerRadius = 6;
    [btnPaste addTarget:self action:@selector(onQuickPaste) forControlEvents:UIControlEventTouchUpInside];
    [c3 addSubview:btnPaste];

    self.tfHost = [self makeInput:@"Host / IP chính (vd: socks5.mkvn.net)" frame:CGRectMake(14, 40, cw - 114, 36) keyboard:UIKeyboardTypeURL secure:NO];
    self.tfPort = [self makeInput:@"Port" frame:CGRectMake(cw - 92, 40, 78, 36) keyboard:UIKeyboardTypeNumberPad secure:NO];
    self.tfUser = [self makeInput:@"Username (để trống nếu không có)" frame:CGRectMake(14, 84, cw - 28, 36) keyboard:UIKeyboardTypeDefault secure:NO];
    self.tfPass = [self makeInput:@"Password" frame:CGRectMake(14, 128, cw - 28, 36) keyboard:UIKeyboardTypeDefault secure:NO];
    self.tfBackupProxy = [self makeInput:@"🔁 Proxy Dự Phòng: host:port:user:pass (tự đổi khi chết)" frame:CGRectMake(14, 174, cw - 28, 36) keyboard:UIKeyboardTypeURL secure:NO];
    [c3 addSubview:self.tfHost];
    [c3 addSubview:self.tfPort];
    [c3 addSubview:self.tfUser];
    [c3 addSubview:self.tfPass];
    [c3 addSubview:self.tfBackupProxy];

    UIButton *btnSave = [UIButton buttonWithType:UIButtonTypeSystem];
    btnSave.frame = CGRectMake(14, 224, cw - 28, 38);
    btnSave.backgroundColor = [self accentGreen];
    [btnSave setTitle:@"💾 LƯU & ÁP DỤNG PROXY NGAY" forState:UIControlStateNormal];
    [btnSave setTitleColor:[UIColor blackColor] forState:UIControlStateNormal];
    btnSave.titleLabel.font = [UIFont boldSystemFontOfSize:14];
    btnSave.layer.cornerRadius = 10;
    [btnSave addTarget:self action:@selector(onSaveAndApply) forControlEvents:UIControlEventTouchUpInside];
    [c3 addSubview:btnSave];

    [self.scrollView addSubview:c3];
    y += 290;

    // CARD 4: Auto-Relaunch & Auto-Relogin Watchdog
    UIView *c4 = [self makeCardWithTitle:@"🔄 TỰ ĐỘNG MỞ LẠI GAME & ĐĂNG NHẬP" width:w y:y height:102];

    UILabel *lblRl = [[UILabel alloc] initWithFrame:CGRectMake(14, 40, cw - 86, 22)];
    lblRl.text = @"Thoát game tự mở lại & Login";
    lblRl.font = [UIFont boldSystemFontOfSize:14];
    lblRl.textColor = [UIColor whiteColor];
    [c4 addSubview:lblRl];

    self.swRelogin = [[UISwitch alloc] initWithFrame:CGRectMake(cw - 66, 36, 51, 31)];
    self.swRelogin.onTintColor = [self accentGreen];
    [self.swRelogin addTarget:self action:@selector(onReloginToggled:) forControlEvents:UIControlEventValueChanged];
    [c4 addSubview:self.swRelogin];

    self.lblWatchdogState = [[UILabel alloc] initWithFrame:CGRectMake(14, 68, cw - 28, 22)];
    self.lblWatchdogState.font = [UIFont systemFontOfSize:12];
    self.lblWatchdogState.textColor = [UIColor colorWithWhite:0.72 alpha:1.0];
    [c4 addSubview:self.lblWatchdogState];

    [self.scrollView addSubview:c4];
    y += 114;

    // CARD 5: Device ID & Hardware Profile Management
    UIView *c5 = [self makeCardWithTitle:@"📱 THÔNG SỐ THIẾT BỊ & SPOOF FULL" width:w y:y height:174];
    self.tfDeviceId = [self makeInput:@"Device ID (UUID)" frame:CGRectMake(14, 38, cw - 28, 36) keyboard:UIKeyboardTypeDefault secure:NO];
    [c5 addSubview:self.tfDeviceId];

    self.lblDeviceProfileSummary = [[UILabel alloc] initWithFrame:CGRectMake(14, 78, cw - 28, 36)];
    self.lblDeviceProfileSummary.font = [UIFont systemFontOfSize:11];
    self.lblDeviceProfileSummary.textColor = [UIColor colorWithWhite:0.78 alpha:1.0];
    self.lblDeviceProfileSummary.numberOfLines = 2;
    self.lblDeviceProfileSummary.text = @"Đang nạp cấu hình thiết bị...";
    [c5 addSubview:self.lblDeviceProfileSummary];

    UIButton *btnRandDevId = [UIButton buttonWithType:UIButtonTypeSystem];
    btnRandDevId.frame = CGRectMake(14, 122, (cw - 36) / 2, 36);
    btnRandDevId.backgroundColor = [UIColor colorWithRed:0.20 green:0.32 blue:0.48 alpha:1.0];
    [btnRandDevId setTitle:@"🎲 Đổi Full Máy Mới" forState:UIControlStateNormal];
    [btnRandDevId setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    btnRandDevId.titleLabel.font = [UIFont boldSystemFontOfSize:13];
    btnRandDevId.layer.cornerRadius = 8;
    [btnRandDevId addTarget:self action:@selector(onRandomDeviceId) forControlEvents:UIControlEventTouchUpInside];
    [c5 addSubview:btnRandDevId];

    UIButton *btnSaveDevId = [UIButton buttonWithType:UIButtonTypeSystem];
    btnSaveDevId.frame = CGRectMake(14 + (cw - 36) / 2 + 8, 122, (cw - 36) / 2, 36);
    btnSaveDevId.backgroundColor = [self accentGreen];
    [btnSaveDevId setTitle:@"💾 Lưu Thông Số" forState:UIControlStateNormal];
    [btnSaveDevId setTitleColor:[UIColor blackColor] forState:UIControlStateNormal];
    btnSaveDevId.titleLabel.font = [UIFont boldSystemFontOfSize:13];
    btnSaveDevId.layer.cornerRadius = 8;
    [btnSaveDevId addTarget:self action:@selector(onSaveDeviceId) forControlEvents:UIControlEventTouchUpInside];
    [c5 addSubview:btnSaveDevId];

    [self.scrollView addSubview:c5];
    y += 186;

    // CARD 6: Clear All Game Data
    UIView *c6 = [self makeCardWithTitle:@"🗑️ WIPE & ĐỔI TOÀN BỘ THIẾT BỊ (CHUYỂN ACC)" width:w y:y height:122];

    UILabel *lblWipeHint = [[UILabel alloc] initWithFrame:CGRectMake(14, 34, cw - 28, 34)];
    lblWipeHint.font = [UIFont systemFontOfSize:11.5];
    lblWipeHint.textColor = [UIColor colorWithWhite:0.75 alpha:1.0];
    lblWipeHint.numberOfLines = 2;
    lblWipeHint.text = @"Tắt game, xoá Keychain/Cache/Auth, giữ cấu hình Tweak và tạo mới toàn bộ IDFV/IDFA/Model/iOS/Tên máy.";
    [c6 addSubview:lblWipeHint];

    UIButton *btnWipe = [UIButton buttonWithType:UIButtonTypeSystem];
    btnWipe.frame = CGRectMake(14, 74, cw - 28, 36);
    btnWipe.backgroundColor = [UIColor colorWithRed:0.78 green:0.20 blue:0.20 alpha:1.0];
    [btnWipe setTitle:@"⚠️ WIPE ACC CŨ & ĐỔI FULL THÔNG SỐ MÁY" forState:UIControlStateNormal];
    [btnWipe setTitleColor:[UIColor whiteColor] forState:UIControlStateNormal];
    btnWipe.titleLabel.font = [UIFont boldSystemFontOfSize:13.0];
    btnWipe.layer.cornerRadius = 8;
    [btnWipe addTarget:self action:@selector(onWipeGameDataPrompt) forControlEvents:UIControlEventTouchUpInside];
    [c6 addSubview:btnWipe];

    [self.scrollView addSubview:c6];
    y += 134;

    // CARD 7: Auto-Quest 150 & Post-Quest Trade
    UIView *c7 = [self makeCardWithTitle:@"⚔️ NHIỆM VỤ 150 & GIAO DỊCH CHUYỂN NGỌC/ZEN" width:w y:y height:248];

    UILabel *lblQ150 = [[UILabel alloc] initWithFrame:CGRectMake(14, 38, cw - 86, 22)];
    lblQ150.text = @"Tự làm Nhiệm vụ 150 (Sebina Devias)";
    lblQ150.font = [UIFont boldSystemFontOfSize:13.5];
    lblQ150.textColor = [UIColor whiteColor];
    [c7 addSubview:lblQ150];

    self.swQuest150 = [[UISwitch alloc] initWithFrame:CGRectMake(cw - 66, 34, 51, 31)];
    self.swQuest150.onTintColor = [self accentGreen];
    [c7 addSubview:self.swQuest150];

    UILabel *lblTrade = [[UILabel alloc] initWithFrame:CGRectMake(14, 76, cw - 86, 22)];
    lblTrade.text = @"Tự chuyển Ngọc & Zen sau Q150";
    lblTrade.font = [UIFont boldSystemFontOfSize:13.5];
    lblTrade.textColor = [UIColor whiteColor];
    [c7 addSubview:lblTrade];

    self.swAutoTrade = [[UISwitch alloc] initWithFrame:CGRectMake(cw - 66, 72, 51, 31)];
    self.swAutoTrade.onTintColor = [self accentGreen];
    [c7 addSubview:self.swAutoTrade];

    self.tfTradePartner = [self makeInput:@"Tên nhân vật nhận (vd: BankAcc1)" frame:CGRectMake(14, 114, cw - 124, 36) keyboard:UIKeyboardTypeDefault secure:NO];
    self.tfTradeServer = [self makeInput:@"Server (0..)" frame:CGRectMake(cw - 102, 114, 88, 36) keyboard:UIKeyboardTypeNumberPad secure:NO];
    [c7 addSubview:self.tfTradePartner];
    [c7 addSubview:self.tfTradeServer];

    UILabel *lblSrvHint = [[UILabel alloc] initWithFrame:CGRectMake(14, 154, cw - 28, 36)];
    lblSrvHint.font = [UIFont systemFontOfSize:11];
    lblSrvHint.textColor = [UIColor colorWithWhite:0.7 alpha:1.0];
    lblSrvHint.numberOfLines = 2;
    lblSrvHint.text = @"Server nhận: 0=Server 1, 1=Server 2... Cả 2 cùng về Noria (175, 110) chuyển toàn bộ ngọc & Zen, xong farmer tự về server cũ!";
    [c7 addSubview:lblSrvHint];

    UIButton *btnSaveQT = [UIButton buttonWithType:UIButtonTypeSystem];
    btnSaveQT.frame = CGRectMake(14, 196, cw - 28, 38);
    btnSaveQT.backgroundColor = [self accentGreen];
    [btnSaveQT setTitle:@"💾 LƯU CẤU HÌNH Q150 & TRADE" forState:UIControlStateNormal];
    [btnSaveQT setTitleColor:[UIColor blackColor] forState:UIControlStateNormal];
    btnSaveQT.titleLabel.font = [UIFont boldSystemFontOfSize:13.5];
    btnSaveQT.layer.cornerRadius = 8;
    [btnSaveQT addTarget:self action:@selector(onSaveQuestTrade) forControlEvents:UIControlEventTouchUpInside];
    [c7 addSubview:btnSaveQT];

    [self.scrollView addSubview:c7];
    y += 260;

    // Quick launch game button
    UIButton *btnLaunch = [UIButton buttonWithType:UIButtonTypeSystem];
    btnLaunch.frame = CGRectMake(14, y, w - 28, 44);
    btnLaunch.backgroundColor = [self accentBlue];
    [btnLaunch setTitle:@"🎮 MỞ GAME REALM OF LEGENDS" forState:UIControlStateNormal];
    [btnLaunch setTitleColor:[UIColor blackColor] forState:UIControlStateNormal];
    btnLaunch.titleLabel.font = [UIFont boldSystemFontOfSize:15];
    btnLaunch.layer.cornerRadius = 12;
    [btnLaunch addTarget:self action:@selector(onLaunchGame) forControlEvents:UIControlEventTouchUpInside];
    [self.scrollView addSubview:btnLaunch];
    y += 64;

    self.scrollView.contentSize = CGSizeMake(w, y);

    [self loadSavedSettings];
    [self refreshLiveStatus];
    self.refreshTimer = [NSTimer scheduledTimerWithTimeInterval:2.0 target:self selector:@selector(refreshLiveStatus) userInfo:nil repeats:YES];

    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(onAppForeground)
                                                 name:UIApplicationWillEnterForegroundNotification
                                               object:nil];
}

- (void)viewWillAppear:(BOOL)animated {
    [super viewWillAppear:animated];
    [self loadSavedSettings];
    [self refreshLiveStatus];
}

- (void)onAppForeground {
    [self loadSavedSettings];
    [self refreshLiveStatus];
}

- (void)dismissKeyboard {
    [self.view endEditing:YES];
}

- (void)showToast:(NSString *)msg isError:(BOOL)isErr {
    self.lblToast.text = msg;
    self.lblToast.backgroundColor = isErr
        ? [UIColor colorWithRed:0.75 green:0.15 blue:0.15 alpha:0.95]
        : [UIColor colorWithRed:0.09 green:0.50 blue:0.26 alpha:0.95];
    [self.scrollView bringSubviewToFront:self.lblToast];
    [UIView animateWithDuration:0.2 animations:^{ self.lblToast.alpha = 1.0; }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.6 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        [UIView animateWithDuration:0.3 animations:^{ self.lblToast.alpha = 0.0; }];
    });
}

- (void)updateScopeHint {
    NSInteger idx = self.segScope.selectedSegmentIndex;
    if (idx == 1) {
        self.lblScopeHint.text = @"🌐 Toàn bộ máy (Login): Safari, Google OAuth & Game đều đi qua Proxy (hỗ trợ user/pass), vẫn bỏ qua mạng LAN 192.168.* cho Cluster!";
    } else if (idx == 2) {
        self.lblScopeHint.text = @"🎮 Chỉ cho Game (Sau Login): Tắt Proxy hệ thống, chỉ riêng Game chạy SOCKS5 nội bộ. Cluster quản lý theo Local IP cực mượt!";
    } else {
        self.lblScopeHint.text = @"⚪ Tắt Proxy: Cả máy và Game dùng kết nối Wi-Fi trực tiếp.";
    }
}

- (void)loadSavedSettings {
    NSData *d = [NSData dataWithContentsOfFile:kTmpProxyPath];
    if (!d) d = [NSData dataWithContentsOfFile:kPrefProxyPath];
    if (d) {
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil];
        if ([dict isKindOfClass:[NSDictionary class]]) {
            BOOL en = [dict[@"enabled"] boolValue];
            NSString *scope = [dict[@"scope"] isKindOfClass:[NSString class]] ? dict[@"scope"] : (en ? @"game" : @"off");
            if (!en || [scope isEqualToString:@"off"]) self.segScope.selectedSegmentIndex = 0;
            else if ([scope isEqualToString:@"system"]) self.segScope.selectedSegmentIndex = 1;
            else self.segScope.selectedSegmentIndex = 2;

            self.tfHost.text = [dict[@"host"] isKindOfClass:[NSString class]] ? dict[@"host"] : @"";
            int port = [dict[@"port"] intValue];
            self.tfPort.text = port > 0 ? [NSString stringWithFormat:@"%d", port] : @"";
            self.tfUser.text = [dict[@"user"] isKindOfClass:[NSString class]] ? dict[@"user"] : @"";
            self.tfPass.text = [dict[@"pass"] isKindOfClass:[NSString class]] ? dict[@"pass"] : @"";

            NSString *bHost = [dict[@"backup_host"] isKindOfClass:[NSString class]] ? dict[@"backup_host"] : @"";
            int bPort = [dict[@"backup_port"] intValue];
            NSString *bUser = [dict[@"backup_user"] isKindOfClass:[NSString class]] ? dict[@"backup_user"] : @"";
            NSString *bPass = [dict[@"backup_pass"] isKindOfClass:[NSString class]] ? dict[@"backup_pass"] : @"";
            if (bHost.length > 0 && bPort > 0) {
                self.tfBackupProxy.text = (bUser.length > 0)
                    ? [NSString stringWithFormat:@"%@:%d:%@:%@", bHost, bPort, bUser, bPass]
                    : [NSString stringWithFormat:@"%@:%d", bHost, bPort];
            } else {
                self.tfBackupProxy.text = @"";
            }
        }
    } else {
        self.segScope.selectedSegmentIndex = 2;
    }
    [self updateScopeHint];

    // Load Auto-Relogin / Watchdog state
    BOOL wdOn = [[NSFileManager defaultManager] fileExistsAtPath:kWatchdogFlag];
    NSString *rl = [NSString stringWithContentsOfFile:kTmpReloginPath encoding:NSUTF8StringEncoding error:nil];
    if (!rl) rl = [NSString stringWithContentsOfFile:kPrefReloginPath encoding:NSUTF8StringEncoding error:nil];
    if (rl) {
        NSString *t = [rl stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if ([t isEqualToString:@"1"] || [t isEqualToString:@"true"]) wdOn = YES;
        else if ([t isEqualToString:@"0"] || [t isEqualToString:@"false"]) wdOn = NO;
    }
    self.swRelogin.on = wdOn;

    // Load Device Profile
    [self refreshDeviceProfileUI];

    // Load Quest 150 & Trade Settings
    NSData *qtd = [NSData dataWithContentsOfFile:kTmpQuestTradePath];
    if (!qtd) qtd = [NSData dataWithContentsOfFile:kPrefQuestTradePath];
    if (qtd) {
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:qtd options:0 error:nil];
        if ([dict isKindOfClass:[NSDictionary class]]) {
            self.swQuest150.on = dict[@"autoQuest150"] ? [dict[@"autoQuest150"] boolValue] : YES;
            self.swAutoTrade.on = dict[@"autoTradeAfterQuest150"] ? [dict[@"autoTradeAfterQuest150"] boolValue] : YES;
            self.tfTradePartner.text = dict[@"tradePartnerName"] ?: @"";
            self.tfTradeServer.text = [NSString stringWithFormat:@"%d", [dict[@"tradePartnerServerIdx"] intValue]];
        }
    } else {
        self.swQuest150.on = YES;
        self.swAutoTrade.on = YES;
        self.tfTradePartner.text = @"";
        self.tfTradeServer.text = @"0";
    }
}

- (void)refreshLiveStatus {
    NSString *lan = getDeviceLanIp();
    self.lblLanIp.text = [NSString stringWithFormat:@"Local IP (Cluster): %@:8888", lan];

    NSData *stData = [NSData dataWithContentsOfFile:kSysStatusPath];
    if (stData) {
        NSDictionary *st = [NSJSONSerialization JSONObjectWithData:stData options:0 error:nil];
        if ([st isKindOfClass:[NSDictionary class]]) {
            BOOL wifiProxy = [st[@"wifi_proxy"] boolValue];
            BOOL relay = [st[@"relay_running"] boolValue];
            BOOL en = [st[@"enabled"] boolValue];
            NSString *sc = st[@"scope"] ?: @"off";
            if (en && [sc isEqualToString:@"system"]) {
                self.lblSysStatus.text = (wifiProxy && relay)
                    ? @"Trạng thái: 🌐 TOÀN BỘ MÁY (Wi-Fi Proxy + LAN OK)"
                    : @"Trạng thái: ⏳ Đang kích hoạt Proxy toàn máy...";
                self.lblSysStatus.textColor = [self accentAmber];
            } else if (en && [sc isEqualToString:@"game"]) {
                self.lblSysStatus.text = @"Trạng thái: 🎮 CHỈ CHO GAME (Wi-Fi trực tiếp)";
                self.lblSysStatus.textColor = [self accentGreen];
            } else {
                self.lblSysStatus.text = @"Trạng thái: ⚪ ĐANG TẮT PROXY";
                self.lblSysStatus.textColor = [UIColor colorWithWhite:0.75 alpha:1.0];
            }
        }
    } else {
        self.lblSysStatus.text = @"Trạng thái: Đang chờ dịch vụ rol_sysproxy...";
        self.lblSysStatus.textColor = [UIColor colorWithWhite:0.75 alpha:1.0];
    }

    BOOL flagExists = [[NSFileManager defaultManager] fileExistsAtPath:kWatchdogFlag];
    self.lblWatchdogState.text = flagExists
        ? @"✅ Đang BẬT: Thoát game hoặc crash sẽ tự mở lại & đăng nhập"
        : @"⏸️ Đang TẮT: Thoát game sẽ không tự mở lại";
    self.lblWatchdogState.textColor = flagExists ? [self accentGreen] : [UIColor colorWithWhite:0.65 alpha:1.0];

    // Helper đọc JSON mới nhất từ /private/var/tmp/ hoặc container Documents của game (tránh giới hạn sandbox của app game)
    NSString *gameContainer = findGameDataContainerPath();
    auto readNewestJson = ^NSDictionary *(NSString *tmpPath, NSString *docName) {
        NSDictionary *best = nil;
        long bestTs = -1;
        NSArray *paths = gameContainer
            ? @[tmpPath, [gameContainer stringByAppendingPathComponent:[@"Documents/" stringByAppendingString:docName]]]
            : @[tmpPath];
        for (NSString *p in paths) {
            NSData *dt = [NSData dataWithContentsOfFile:p];
            if (!dt) continue;
            NSDictionary *d = [NSJSONSerialization JSONObjectWithData:dt options:0 error:nil];
            if ([d isKindOfClass:[NSDictionary class]]) {
                long ts = [d[@"updated"] longValue];
                if (ts >= bestTs) { bestTs = ts; best = d; }
            }
        }
        return best;
    };

    // 1. Cập nhật Banner Cảnh Báo Sức Khỏe Proxy Tức Thì (rol_proxy_health.json)
    NSDictionary *h = readNewestJson(kProxyHealthPath, @"rol_proxy_health.json");
    if (h) {
        NSString *hst = h[@"status"] ?: @"ok";
        NSString *ah = h[@"active_host"] ?: @"";
        int ap = [h[@"active_port"] intValue];
        NSString *err = h[@"error"] ?: @"";
        long upd = [h[@"updated"] longValue];
        long age = (long)[[NSDate date] timeIntervalSince1970] - upd;
        if ([hst isEqualToString:@"dead"] && age < 600) {
            self.lblProxyHealthBanner.backgroundColor = [UIColor colorWithRed:0.75 green:0.12 blue:0.12 alpha:1.0];
            self.lblProxyHealthBanner.text = [NSString stringWithFormat:@"⛔ PROXY CHẾT (%@:%d)\n%@", ah, ap, err.length > 0 ? err : @"Kiểm tra hoặc đổi Proxy mới ngay!"];
        } else if ([hst isEqualToString:@"backup_active"]) {
            self.lblProxyHealthBanner.backgroundColor = [UIColor colorWithRed:0.72 green:0.44 blue:0.04 alpha:1.0];
            self.lblProxyHealthBanner.text = [NSString stringWithFormat:@"🔁 ĐANG CHẠY PROXY DỰ PHÒNG (%@:%d)\nProxy chính lỗi: %@", ah, ap, err];
        } else {
            self.lblProxyHealthBanner.backgroundColor = [UIColor colorWithRed:0.07 green:0.38 blue:0.20 alpha:1.0];
            self.lblProxyHealthBanner.text = (ah.length > 0 && ap > 0)
                ? [NSString stringWithFormat:@"🟢 Proxy ổn định (%@:%d)", ah, ap]
                : @"🟢 Proxy hoạt động tốt";
        }
    }

    // 2. Cập nhật Bảng Thống Kê Hiệu Suất Farm Live (rol_live_stats.json)
    NSDictionary *ls = readNewestJson(kLiveStatsPath, @"rol_live_stats.json");
    if (ls) {
        long age = (long)[[NSDate date] timeIntervalSince1970] - [ls[@"updated"] longValue];
        NSString *hero = ls[@"character"] ?: @"Hero";
        int lvl = [ls[@"level"] intValue];
        NSString *mapN = ls[@"map"] ?: @"--";
        int mins = [ls[@"session_min"] intValue];
        NSString *expH = ls[@"exp_per_hour_str"] ?: @"--";
        NSString *zenH = ls[@"zen_per_hour_str"] ?: @"--";
        int lvlGain = [ls[@"levels_gained"] intValue];
        int jewels = [ls[@"jewels"] intValue];
        int rares = [ls[@"rares"] intValue];
        int armorP = [ls[@"armor_pieces"] intValue];
        NSString *arrStr = ls[@"arrows_str"] ?: @"--";
        int deaths = [ls[@"deaths"] intValue];
        int kites = [ls[@"kites"] intValue];
        NSString *guardStr = ls[@"death_guard"] ?: @"OK";

        self.lblFarmHeader.text = [NSString stringWithFormat:@"%@ %@ (Lv.%d • %@) • %dm%@",
                                   (age <= 20 ? @"🟢" : @"⚪"), hero, lvl, mapN, mins,
                                   (lvlGain > 0 ? [NSString stringWithFormat:@" (+%d Lv)", lvlGain] : @"")];
        self.lblFarmRates.text = [NSString stringWithFormat:@"📈 EXP: %@  |  💰 Zen: %@", expH, zenH];
        self.lblFarmGearLoot.text = [NSString stringWithFormat:@"💎 Ngọc: %d  ✨ Quý: %d  |  🛡️ Giáp: %d/5  🏹 Tên: %@\n💀 Chết: %d  |  🏃 Kite: %d  |  Guard: %@",
                                     jewels, rares, armorP, arrStr, deaths, kites, guardStr];
    }

    // 3. Nếu đang trong thời gian nghỉ định kỳ / bảo trì server -> hiển thị Toast & trạng thái đếm ngược trực tiếp
    NSDictionary *cd = readNewestJson(@"/private/var/tmp/rol_login_cooldown.json", @"rol_login_cooldown.json");
    if (cd && [cd[@"in_cooldown"] boolValue]) {
        long untilTs = [cd[@"cooldown_until"] longValue];
        long nowTs = (long)[[NSDate date] timeIntervalSince1970];
        long rem = (untilTs > nowTs) ? (untilTs - nowTs) : [cd[@"remaining_seconds"] longValue];
        if (rem > 0) {
            NSString *reason = cd[@"reason"] ?: @"cooldown";
            BOOL isMaint = [reason isEqualToString:@"server_maintenance"] || [reason isEqualToString:@"server_under_development"];
            NSString *tag = isMaint ? @"🛠️ SERVER BẢO TRÌ" : ([reason isEqualToString:@"scheduled_rest"] ? @"☕ ĐANG NGHỈ NGƠI" : @"⏳ ĐANG TẠM NGHỈ");
            NSString *cdBanner = [NSString stringWithFormat:@"%@ — Còn %02ld:%02ld sẽ tự mở lại", tag, rem / 60, rem % 60];
            self.lblWatchdogState.text = cdBanner;
            self.lblWatchdogState.textColor = isMaint ? [self accentAmber] : [UIColor colorWithRed:0.45 green:0.78 blue:1.0 alpha:1.0];
        }
    }
}

- (void)onScopeChanged:(UISegmentedControl *)seg {
    [self updateScopeHint];
    [self onSaveAndApply];
}

- (void)onQuickPaste {
    NSString *clip = [UIPasteboard generalPasteboard].string;
    if (!clip || clip.length == 0) {
        [self showToast:@"Clipboard đang trống!" isError:YES];
        return;
    }
    NSString *trimmed = [clip stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    // Strip socks5:// prefix if present
    if ([trimmed.lowercaseString hasPrefix:@"socks5://"]) trimmed = [trimmed substringFromIndex:9];
    else if ([trimmed.lowercaseString hasPrefix:@"http://"]) trimmed = [trimmed substringFromIndex:7];

    // Support user:pass@host:port OR host:port:user:pass
    if ([trimmed containsString:@"@"]) {
        NSArray *atParts = [trimmed componentsSeparatedByString:@"@"];
        if (atParts.count == 2) {
            NSArray *up = [atParts[0] componentsSeparatedByString:@":"];
            NSArray *hp = [atParts[1] componentsSeparatedByString:@":"];
            if (hp.count >= 2) { self.tfHost.text = hp[0]; self.tfPort.text = hp[1]; }
            if (up.count >= 1) self.tfUser.text = up[0];
            if (up.count >= 2) self.tfPass.text = up[1];
            [self showToast:@"✅ Đã tách user:pass@host:port!" isError:NO];
            return;
        }
    }
    NSArray *parts = [trimmed componentsSeparatedByString:@":"];
    if (parts.count >= 2) {
        self.tfHost.text = parts[0];
        self.tfPort.text = parts[1];
        self.tfUser.text = (parts.count >= 3) ? parts[2] : @"";
        self.tfPass.text = (parts.count >= 4) ? parts[3] : @"";
        [self showToast:@"✅ Đã dán & tách Proxy tự động!" isError:NO];
    } else {
        [self showToast:@"Định dạng hợp lệ: host:port:user:pass" isError:YES];
    }
}

- (void)pushCmdToRunningGame:(NSString *)query {
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:8888/cmd?%@", query]];
    if (!url) return;
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:2.0];
    req.HTTPMethod = @"GET";
    [[[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData *d, NSURLResponse *r, NSError *e) {}] resume];
}

- (void)onSaveAndApply {
    [self dismissKeyboard];
    NSInteger idx = self.segScope.selectedSegmentIndex;
    NSString *scope = (idx == 1) ? @"system" : ((idx == 2) ? @"game" : @"off");
    BOOL enabled = (idx != 0);

    NSString *rawHost = [self.tfHost.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    NSString *host = rawHost;
    int port = [self.tfPort.text intValue];
    NSString *user = [self.tfUser.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    NSString *pass = [self.tfPass.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";

    // Auto-split in case user pasted host:port:user:pass directly into host field
    sanitizeAndSplitProxy(rawHost, &host, &port, &user, &pass);
    self.tfHost.text = host;
    if (port > 0) self.tfPort.text = [NSString stringWithFormat:@"%d", port];
    if (user.length > 0) self.tfUser.text = user;
    if (pass.length > 0) self.tfPass.text = pass;

    if (enabled && (host.length == 0 || port <= 0)) {
        [self showToast:@"⚠️ Vui lòng nhập Host và Port Proxy trước!" isError:YES];
        return;
    }

    // Preserve existing autoParty/telemetry flags if present
    BOOL autoParty = YES, telemetry = YES;
    NSData *oldData = [NSData dataWithContentsOfFile:kTmpProxyPath];
    if (oldData) {
        NSDictionary *oldDict = [NSJSONSerialization JSONObjectWithData:oldData options:0 error:nil];
        if ([oldDict isKindOfClass:[NSDictionary class]]) {
            if (oldDict[@"autoParty"]) autoParty = [oldDict[@"autoParty"] boolValue];
            if (oldDict[@"telemetry"]) telemetry = [oldDict[@"telemetry"] boolValue];
        }
    }

    NSString *bRaw = [self.tfBackupProxy.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    NSString *bHost = @"", *bUser = @"", *bPass = @"";
    int bPort = 0;
    if (bRaw.length > 0) {
        sanitizeAndSplitProxy(bRaw, &bHost, &bPort, &bUser, &bPass);
    }

    NSDictionary *cfg = @{
        @"enabled": @(enabled),
        @"scope": scope,
        @"host": host,
        @"port": @(port),
        @"user": user,
        @"pass": pass,
        @"backup_host": bHost ?: @"",
        @"backup_port": @(bPort),
        @"backup_user": bUser ?: @"",
        @"backup_pass": bPass ?: @"",
        @"autoParty": @(autoParty),
        @"telemetry": @(telemetry),
        @"updated": @((long)[[NSDate date] timeIntervalSince1970])
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:cfg options:NSJSONWritingPrettyPrinted error:nil];
    if (json) {
        [json writeToFile:kTmpProxyPath atomically:NO];
        chmod(kTmpProxyPath.UTF8String, 0666);
        [json writeToFile:kPrefProxyPath atomically:NO];
        chmod(kPrefProxyPath.UTF8String, 0666);
    }
    // Xóa cảnh báo Proxy chết cũ ngay khi người dùng lưu cấu hình Proxy mới (cả /tmp và Documents game)
    unlink(kProxyHealthPath.UTF8String);
    NSString *gc = findGameDataContainerPath();
    if (gc) {
        unlink([[gc stringByAppendingPathComponent:@"Documents/rol_proxy_health.json"] UTF8String]);
    }

    // Also sync live into RealmofLegends if running
    NSCharacterSet *qSet = [NSCharacterSet URLQueryAllowedCharacterSet];
    NSString *q = [NSString stringWithFormat:@"action=set_proxy&enabled=%d&host=%@&port=%d&user=%@&pass=%@&backup_host=%@&backup_port=%d&backup_user=%@&backup_pass=%@",
                   enabled ? 1 : 0,
                   [host stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @"",
                   port,
                   [user stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @"",
                   [pass stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @"",
                   [bHost stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @"",
                   bPort,
                   [bUser stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @"",
                   [bPass stringByAddingPercentEncodingWithAllowedCharacters:qSet] ?: @""];
    [self pushCmdToRunningGame:q];

    NSString *msg = (idx == 1)
        ? @"🌐 Đã bật Proxy TOÀN BỘ MÁY (Login) — giữ nguyên LAN IP!"
        : ((idx == 2) ? @"🎮 Đã chuyển Proxy CHỈ CHO GAME — Cluster LAN sẵn sàng!" : @"⚪ Đã TẮT Proxy toàn bộ!");
    [self showToast:msg isError:NO];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.2 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        [self refreshLiveStatus];
    });
}

- (void)onReloginToggled:(UISwitch *)sw {
    BOOL on = sw.on;
    NSString *val = on ? @"1\n" : @"0\n";
    [val writeToFile:kTmpReloginPath atomically:NO encoding:NSUTF8StringEncoding error:nil];
    chmod(kTmpReloginPath.UTF8String, 0666);
    [val writeToFile:kPrefReloginPath atomically:NO encoding:NSUTF8StringEncoding error:nil];
    chmod(kPrefReloginPath.UTF8String, 0666);

    if (on) {
        [@"1\n" writeToFile:kWatchdogFlag atomically:NO encoding:NSUTF8StringEncoding error:nil];
        chmod(kWatchdogFlag.UTF8String, 0666);
    } else {
        unlink(kWatchdogFlag.UTF8String);
    }

    // Push live to game if running
    [self pushCmdToRunningGame:[NSString stringWithFormat:@"action=set_auto_relogin&enabled=%d", on ? 1 : 0]];

    [self refreshLiveStatus];
    [self showToast:(on ? @"✅ Đã BẬT tự động mở lại game & login!" : @"⏸️ Đã TẮT tự động mở lại game!") isError:NO];
}

- (void)onCheckIps {
    NSString *rawHost = [self.tfHost.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    NSString *host = rawHost;
    int port = [self.tfPort.text intValue];
    NSString *user = [self.tfUser.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    NSString *pass = [self.tfPass.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";

    // Auto-split in case user pasted host:port:user:pass directly into host field
    sanitizeAndSplitProxy(rawHost, &host, &port, &user, &pass);
    self.tfHost.text = host;
    if (port > 0) self.tfPort.text = [NSString stringWithFormat:@"%d", port];
    if (user.length > 0) self.tfUser.text = user;
    if (pass.length > 0) self.tfPass.text = pass;

    self.lblRealIp.text = @"IP Thật: Đang kiểm tra...";
    self.lblProxyIp.text = @"IP Proxy: Đang kiểm tra...";

    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
        NSString *realIp = fetchDirectPublicIp();
        NSString *proxyIp = fetchSocks5PublicIp(host, port, user, pass);
        dispatch_async(dispatch_get_main_queue(), ^{
            self.lblRealIp.text = [NSString stringWithFormat:@"IP Thật: %@", realIp];
            self.lblProxyIp.text = [NSString stringWithFormat:@"IP Proxy: %@", proxyIp];
        });
    });
}

- (void)refreshDeviceProfileUI {
    NSDictionary *prof = readCurrentDeviceProfile();
    if (!prof) {
        NSString *curId = readCurrentDeviceId();
        prof = generateRandomDeviceProfileDict(curId.length >= 16 ? curId : nil);
        saveDeviceProfileEverywhere(prof);
    }
    self.tfDeviceId.text = prof[@"device_id"] ?: @"";
    if (self.lblDeviceProfileSummary) {
        self.lblDeviceProfileSummary.text = [NSString stringWithFormat:@"Model: %@ (%@) | iOS %@ (%@)\nTên: %@ | IDFA: %@",
                                             prof[@"machine"] ?: @"?",
                                             prof[@"hw_model"] ?: @"?",
                                             prof[@"os_version"] ?: @"?",
                                             prof[@"os_build"] ?: @"?",
                                             prof[@"device_name"] ?: @"iPhone",
                                             ([prof[@"idfa"] length] >= 8 ? [prof[@"idfa"] substringToIndex:8] : @"?")];
    }
}

- (void)onRandomDeviceId {
    NSDictionary *prof = generateRandomDeviceProfileDict(nil);
    saveDeviceProfileEverywhere(prof);
    [self refreshDeviceProfileUI];
    [self showToast:[NSString stringWithFormat:@"🎲 Đã đổi Full máy mới: %@ (iOS %@)", prof[@"machine"], prof[@"os_version"]] isError:NO];
}

- (void)onSaveDeviceId {
    [self dismissKeyboard];
    NSString *dId = [self.tfDeviceId.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (!dId || dId.length < 16) {
        [self showToast:@"⚠️ Device ID phải có ít nhất 16 ký tự!" isError:YES];
        return;
    }
    saveDeviceIdEverywhere(dId);
    [self refreshDeviceProfileUI];
    [self showToast:@"💾 Đã lưu bộ thông số thiết bị thành công!" isError:NO];
}

- (void)onWipeGameDataPrompt {
    UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"Wipe sạch & Đổi Full Thông Số Máy?"
                                                                   message:@"Thao tác này sẽ:\n1. Tắt game Realm of Legends\n2. Xoá toàn bộ Cache, Keychain, Auth Session, Cookies, PlayerPrefs cũ (giữ nguyên cấu hình Tweak)\n3. Tạo mới toàn bộ IDFV, IDFA, Model máy, Phiên bản iOS & Tên thiết bị."
                                                            preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"Huỷ" style:UIAlertActionStyleCancel handler:nil]];
    [alert addAction:[UIAlertAction actionWithTitle:@"Wipe & Đổi Máy Mới" style:UIAlertActionStyleDestructive handler:^(UIAlertAction *action) {
        NSDictionary *prof = clearAllGameData();
        [self refreshDeviceProfileUI];
        [self showToast:[NSString stringWithFormat:@"✅ Đã Wipe sạch & đổi sang %@ (iOS %@)!", prof[@"machine"], prof[@"os_version"]] isError:NO];
    }]];
    [self presentViewController:alert animated:YES completion:nil];
}

- (void)onSaveQuestTrade {
    [self dismissKeyboard];
    NSString *partner = [self.tfTradePartner.text stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    int srvIdx = [self.tfTradeServer.text intValue];
    BOOL q150 = self.swQuest150.on;
    BOOL tr = self.swAutoTrade.on;

    NSDictionary *dict = @{
        @"autoQuest150": @(q150),
        @"autoTradeAfterQuest150": @(tr),
        @"tradePartnerName": partner ?: @"",
        @"tradePartnerServerIdx": @(srvIdx),
        @"homeServerIdx": @(-1)
    };
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:NSJSONWritingPrettyPrinted error:nil];
    if (data) {
        [data writeToFile:kTmpQuestTradePath atomically:NO];
        chmod(kTmpQuestTradePath.UTF8String, 0666);
        [data writeToFile:kPrefQuestTradePath atomically:NO];
        chmod(kPrefQuestTradePath.UTF8String, 0666);

        NSString *container = findGameDataContainerPath();
        if (container) {
            NSString *docPath = [container stringByAppendingPathComponent:@"Documents/rol_quest_trade.json"];
            [data writeToFile:docPath atomically:NO];
            chmod(docPath.UTF8String, 0666);
        }
    }
    [self showToast:@"💾 Đã lưu cấu hình Q150 & Trade thành công!" isError:NO];
}

- (void)onLaunchGame {
    Class wsClass = objc_getClass("LSApplicationWorkspace");
    if (wsClass) {
        id ws = ((id (*)(id, SEL))objc_msgSend)(wsClass, NSSelectorFromString(@"defaultWorkspace"));
        if (ws) {
            ((BOOL (*)(id, SEL, NSString *))objc_msgSend)(ws, NSSelectorFromString(@"openApplicationWithBundleID:"), @"app.realmoflegends.game");
            return;
        }
    }
    [self showToast:@"Không mở được game tự động, hãy mở ngoài màn hình chính!" isError:YES];
}

@end

@interface ROLControlAppDelegate : UIResponder <UIApplicationDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@implementation ROLControlAppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    self.window = [[UIWindow alloc] initWithFrame:[UIScreen mainScreen].bounds];
    self.window.rootViewController = [[ROLControlViewController alloc] init];
    [self.window makeKeyAndVisible];
    return YES;
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([ROLControlAppDelegate class]));
    }
}
