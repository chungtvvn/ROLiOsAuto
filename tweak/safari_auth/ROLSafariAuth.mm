#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <CommonCrypto/CommonHMAC.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import <sys/stat.h>

static NSString * const kSafariAccountPathJB  = @"/var/jb/tmp/rol_safari_account.json";
static NSString * const kSafariAccountPathTmp = @"/private/var/tmp/rol_safari_account.json";
static NSString * const kSafariStatusPathJB   = @"/var/jb/tmp/rol_safari_status.json";
static NSString * const kImportedGenDefaults  = @"ROLSafariImportedGen";

static NSHashTable<WKWebView *> *s_trackedWebViews = nil;
static BOOL s_importInProgress = NO;
static NSMutableArray<void (^)(void)> *s_pendingAfterImport = nil;

static id (*orig_WKWebView_initWithFrameConfig)(id, SEL, CGRect, WKWebViewConfiguration *) = NULL;
static WKNavigation *(*orig_WKWebView_loadRequest)(id, SEL, NSURLRequest *) = NULL;

static NSDictionary *loadSafariAccountConfig(void) {
    NSArray<NSString *> *paths = @[ kSafariAccountPathJB, kSafariAccountPathTmp ];
    NSString *bestPath = nil;
    time_t bestMtime = 0;
    for (NSString *p in paths) {
        struct stat st = {};
        if (stat(p.UTF8String, &st) == 0 && st.st_size > 2 && st.st_mtime >= bestMtime) {
            bestMtime = st.st_mtime;
            bestPath = p;
        }
    }
    if (!bestPath) return nil;
    NSData *data = [NSData dataWithContentsOfFile:bestPath];
    if (!data || data.length < 2) return nil;
    NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [dict isKindOfClass:[NSDictionary class]] ? dict : nil;
}

static NSString *computeBase32TOTP(NSString *secret) {
    if (![secret isKindOfClass:[NSString class]] || secret.length == 0) return @"";
    NSString *clean = [[secret uppercaseString] stringByReplacingOccurrencesOfString:@" " withString:@""];
    clean = [clean stringByReplacingOccurrencesOfString:@"=" withString:@""];
    clean = [clean stringByReplacingOccurrencesOfString:@"-" withString:@""];
    if (clean.length == 0) return @"";

    NSMutableData *keyData = [NSMutableData data];
    uint32_t buffer = 0;
    int bitsLeft = 0;
    for (NSUInteger i = 0; i < clean.length; i++) {
        unichar ch = [clean characterAtIndex:i];
        int val = -1;
        if (ch >= 'A' && ch <= 'Z') val = ch - 'A';
        else if (ch >= '2' && ch <= '7') val = 26 + (ch - '2');
        else continue;
        buffer = (buffer << 5) | (uint32_t)val;
        bitsLeft += 5;
        if (bitsLeft >= 8) {
            uint8_t b = (uint8_t)((buffer >> (bitsLeft - 8)) & 0xFF);
            [keyData appendBytes:&b length:1];
            bitsLeft -= 8;
        }
    }
    if (keyData.length == 0) return @"";

    uint64_t counter = (uint64_t)time(NULL) / 30ULL;
    uint8_t msg[8];
    for (int i = 7; i >= 0; i--) {
        msg[i] = (uint8_t)(counter & 0xFF);
        counter >>= 8;
    }

    uint8_t digest[CC_SHA1_DIGEST_LENGTH];
    CCHmac(kCCHmacAlgSHA1, keyData.bytes, keyData.length, msg, sizeof(msg), digest);
    int offset = digest[CC_SHA1_DIGEST_LENGTH - 1] & 0x0F;
    uint32_t binCode = ((uint32_t)(digest[offset] & 0x7F) << 24) |
                       ((uint32_t)(digest[offset + 1] & 0xFF) << 16) |
                       ((uint32_t)(digest[offset + 2] & 0xFF) << 8) |
                       ((uint32_t)(digest[offset + 3] & 0xFF));
    uint32_t otp = binCode % 1000000U;
    return [NSString stringWithFormat:@"%06u", otp];
}

static NSHTTPCookie *cookieFromJSONDict(NSDictionary *c) {
    if (![c isKindOfClass:[NSDictionary class]]) return nil;
    NSString *name = [c[@"name"] isKindOfClass:[NSString class]] ? c[@"name"] : nil;
    NSString *value = [c[@"value"] isKindOfClass:[NSString class]] ? c[@"value"] : nil;
    NSString *domain = [c[@"domain"] isKindOfClass:[NSString class]] ? c[@"domain"] : nil;
    NSString *path = [c[@"path"] isKindOfClass:[NSString class]] ? c[@"path"] : @"/";
    if (!name.length || !value || !domain.length) return nil;

    BOOL hostOnly = [c[@"hostOnly"] boolValue] || ![domain hasPrefix:@"."];
    BOOL secure = [c[@"secure"] boolValue];
    double expTs = [c[@"expirationDate"] respondsToSelector:@selector(doubleValue)] ? [c[@"expirationDate"] doubleValue] : 0.0;

    NSString *cleanHost = [domain hasPrefix:@"."] ? [domain substringFromIndex:1] : domain;
    NSString *scheme = secure ? @"https" : @"http";
    NSURL *originURL = [NSURL URLWithString:[NSString stringWithFormat:@"%@://%@", scheme, cleanHost]];
    if (!originURL) return nil;

    NSMutableDictionary *props = [NSMutableDictionary dictionary];
    props[NSHTTPCookieName] = name;
    props[NSHTTPCookieValue] = value;
    props[NSHTTPCookiePath] = path.length ? path : @"/";
    props[NSHTTPCookieOriginURL] = originURL;
    if (!hostOnly && [domain hasPrefix:@"."]) {
        props[NSHTTPCookieDomain] = domain;
    }
    if (secure) {
        props[NSHTTPCookieSecure] = @"TRUE";
    }
    if (expTs > 0.0) {
        props[NSHTTPCookieExpires] = [NSDate dateWithTimeIntervalSince1970:expTs];
    } else {
        props[NSHTTPCookieDiscard] = @"TRUE";
    }
    return [NSHTTPCookie cookieWithProperties:props];
}

static BOOL isGoogleDomainString(NSString *s) {
    if (!s) return NO;
    NSString *l = [s lowercaseString];
    return ([l containsString:@"google."] || [l containsString:@"youtube."] || [l containsString:@"gstatic."] || [l containsString:@"googleapis."]);
}

static void recordSafariStatus(NSString *state, NSString *urlStr, NSString *email) {
    @try {
        NSDictionary *st = @{
            @"state": state ?: @"",
            @"url": urlStr ?: @"",
            @"email": email ?: @"",
            @"ts": @((long)[[NSDate date] timeIntervalSince1970]),
            @"bundle": [NSBundle mainBundle].bundleIdentifier ?: @""
        };
        NSData *d = [NSJSONSerialization dataWithJSONObject:st options:0 error:nil];
        if (d) {
            [d writeToFile:kSafariStatusPathJB atomically:YES];
            chmod(kSafariStatusPathJB.UTF8String, 0666);
        }
    } @catch (id ex) {}
}

static void runCookieImportIfNeeded(void (^completion)(void)) {
    dispatch_async(dispatch_get_main_queue(), ^{
        NSDictionary *cfg = loadSafariAccountConfig();
        NSString *gen = [cfg[@"gen"] isKindOfClass:[NSString class]] ? cfg[@"gen"] : @"";
        if (!cfg || gen.length == 0) {
            if (completion) completion();
            return;
        }

        NSString *doneGen = [[NSUserDefaults standardUserDefaults] stringForKey:kImportedGenDefaults];
        if ([doneGen isEqualToString:gen]) {
            if (completion) completion();
            return;
        }

        if (s_importInProgress) {
            if (completion) {
                if (!s_pendingAfterImport) s_pendingAfterImport = [NSMutableArray array];
                [s_pendingAfterImport addObject:[completion copy]];
            }
            return;
        }

        s_importInProgress = YES;
        if (completion) {
            if (!s_pendingAfterImport) s_pendingAfterImport = [NSMutableArray array];
            [s_pendingAfterImport addObject:[completion copy]];
        }

        NSString *bundleId = [NSBundle mainBundle].bundleIdentifier ?: @"";
        BOOL isSafariViewSvc = [bundleId isEqualToString:@"com.apple.SafariViewService"];

        WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
        WKHTTPCookieStore *httpStore = store.httpCookieStore;
        NSArray *cookiesRaw = [cfg[@"cookies"] isKindOfClass:[NSArray class]] ? cfg[@"cookies"] : @[];

        // Find target SID value to avoid double-wiping when SafariViewService opens after MobileSafari
        NSString *targetSidVal = nil;
        for (NSDictionary *c in cookiesRaw) {
            if ([c isKindOfClass:[NSDictionary class]] && [c[@"name"] isEqualToString:@"SID"] && [c[@"domain"] isEqualToString:@".google.com"]) {
                targetSidVal = c[@"value"];
                break;
            }
        }

        void (^finishAll)(void) = ^{
            s_importInProgress = NO;
            NSArray *cbs = [s_pendingAfterImport copy];
            [s_pendingAfterImport removeAllObjects];
            for (void (^cb)(void) in cbs) {
                cb();
            }
        };

        void (^doInsert)(void) = ^{
            dispatch_group_t grp = dispatch_group_create();
            __block int okCount = 0;
            NSHTTPCookieStorage *sharedStore = [NSHTTPCookieStorage sharedHTTPCookieStorage];

            for (NSDictionary *c in cookiesRaw) {
                NSHTTPCookie *cookie = cookieFromJSONDict(c);
                if (!cookie) continue;
                [sharedStore setCookie:cookie];
                dispatch_group_enter(grp);
                [httpStore setCookie:cookie completionHandler:^{
                    okCount++;
                    dispatch_group_leave(grp);
                }];
            }

            dispatch_group_notify(grp, dispatch_get_main_queue(), ^{
                [[NSUserDefaults standardUserDefaults] setObject:gen forKey:kImportedGenDefaults];
                [[NSUserDefaults standardUserDefaults] synchronize];
                NSLog(@"[ROLSafariAuth] ✅ Imported %d/%lu Google cookies (gen=%@, email=%@, bundle=%@)",
                      okCount, (unsigned long)cookiesRaw.count, gen, cfg[@"email"] ?: @"", bundleId);
                recordSafariStatus(@"cookies_imported", @"", cfg[@"email"] ?: @"");
                finishAll();
            });
        };

        void (^clearAndImport)(void) = ^{
            // 1. Wipe old Google/YouTube data records & cookies before importing new account
            NSSet *allTypes = [WKWebsiteDataStore allWebsiteDataTypes];
            [store fetchDataRecordsOfTypes:allTypes completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) {
                NSMutableArray *toRemove = [NSMutableArray array];
                for (WKWebsiteDataRecord *rec in records) {
                    if (isGoogleDomainString(rec.displayName)) {
                        [toRemove addObject:rec];
                    }
                }
                void (^wipeCookiesStep)(void) = ^{
                    NSHTTPCookieStorage *sharedStore = [NSHTTPCookieStorage sharedHTTPCookieStorage];
                    for (NSHTTPCookie *sc in [[sharedStore cookies] copy]) {
                        if (isGoogleDomainString(sc.domain)) {
                            [sharedStore deleteCookie:sc];
                        }
                    }
                    [httpStore getAllCookies:^(NSArray<NSHTTPCookie *> *existing) {
                        dispatch_group_t delGrp = dispatch_group_create();
                        for (NSHTTPCookie *ec in existing) {
                            if (isGoogleDomainString(ec.domain)) {
                                dispatch_group_enter(delGrp);
                                [httpStore deleteCookie:ec completionHandler:^{
                                    dispatch_group_leave(delGrp);
                                }];
                            }
                        }
                        dispatch_group_notify(delGrp, dispatch_get_main_queue(), doInsert);
                    }];
                };

                if (toRemove.count > 0) {
                    [store removeDataOfTypes:allTypes forDataRecords:toRemove completionHandler:wipeCookiesStep];
                } else {
                    wipeCookiesStep();
                }
            }];
        };

        if (isSafariViewSvc && targetSidVal.length > 0) {
            [httpStore getAllCookies:^(NSArray<NSHTTPCookie *> *existing) {
                BOOL alreadyHasTarget = NO;
                for (NSHTTPCookie *ec in existing) {
                    if ([ec.name isEqualToString:@"SID"] && [ec.value isEqualToString:targetSidVal]) {
                        alreadyHasTarget = YES;
                        break;
                    }
                }
                if (alreadyHasTarget) {
                    [[NSUserDefaults standardUserDefaults] setObject:gen forKey:kImportedGenDefaults];
                    [[NSUserDefaults standardUserDefaults] synchronize];
                    NSLog(@"[ROLSafariAuth] ℹ️ SafariViewService already shares active Google cookie (gen=%@)", gen);
                    finishAll();
                } else {
                    clearAndImport();
                }
            }];
        } else {
            clearAndImport();
        }
    });
}

static NSString *jsonEscapedString(NSString *s) {
    if (!s) return @"\"\"";
    NSData *d = [NSJSONSerialization dataWithJSONObject:@[s] options:0 error:nil];
    if (!d || d.length < 4) return @"\"\"";
    NSString *arr = [[NSString alloc] initWithData:d encoding:NSUTF8StringEncoding];
    return [arr substringWithRange:NSMakeRange(1, arr.length - 2)];
}

static void runGoogleAutoFillOnWebView(WKWebView *wv) {
    if (!wv || wv.isLoading) return;
    NSURL *url = wv.URL;
    NSString *host = [url.host lowercaseString] ?: @"";
    if (![host containsString:@"google.com"]) return;

    NSDictionary *cfg = loadSafariAccountConfig();
    if (!cfg) return;
    NSString *email = [cfg[@"email"] isKindOfClass:[NSString class]] ? cfg[@"email"] : @"";
    NSString *pass  = [cfg[@"password"] isKindOfClass:[NSString class]] ? cfg[@"password"] : @"";
    NSString *totpSecret = [cfg[@"totp_secret"] isKindOfClass:[NSString class]] ? cfg[@"totp_secret"] : @"";
    if ([host isEqualToString:@"myaccount.google.com"]) {
        [wv evaluateJavaScript:@"document.title + ' | ' + (document.body ? (document.body.innerText||'').slice(0,180) : '')"
             completionHandler:^(id res, NSError *err) {
            if ([res isKindOfClass:[NSString class]]) {
                recordSafariStatus(@"myaccount_loaded", url.absoluteString, [NSString stringWithFormat:@"%@ :: %@", email, res]);
            }
        }];
        return;
    }

    if (![host containsString:@"accounts.google.com"]) return;
    if (email.length == 0) return;

    NSString *otp = computeBase32TOTP(totpSecret);
    NSString *js = [NSString stringWithFormat:
        @"(function(){\n"
        "  try {\n"
        "    var href = location.href || '';\n"
        "    var email = %@;\n"
        "    var pass = %@;\n"
        "    var otp = %@;\n"
        "    function setInput(el, val) {\n"
        "      if (!el || !val) return false;\n"
        "      el.focus();\n"
        "      var nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;\n"
        "      nativeSetter.call(el, val);\n"
        "      el.dispatchEvent(new Event('input', {bubbles:true}));\n"
        "      el.dispatchEvent(new Event('change', {bubbles:true}));\n"
        "      return true;\n"
        "    }\n"
        "    function isVis(el) { return !!(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0)); }\n"
        "    // 1. Account chooser matching imported email\n"
        "    var chooserEl = document.querySelector('[data-email=\"' + email + '\"]') || document.querySelector('[data-identifier=\"' + email + '\"]');\n"
        "    if (chooserEl && isVis(chooserEl) && !chooserEl.dataset.rolClicked) {\n"
        "      chooserEl.dataset.rolClicked = '1';\n"
        "      chooserEl.click();\n"
        "      return 'clicked_chooser:' + href;\n"
        "    }\n"
        "    // 2. Email identifier input\n"
        "    var emailInput = document.querySelector('input[type=\"email\"]#identifierId, input[name=\"identifier\"]');\n"
        "    if (emailInput && isVis(emailInput) && !emailInput.dataset.rolFilled) {\n"
        "      emailInput.dataset.rolFilled = '1';\n"
        "      setInput(emailInput, email);\n"
        "      setTimeout(function(){ var b = document.querySelector('#identifierNext button, #identifierNext'); if (b) b.click(); }, 350);\n"
        "      return 'filled_email:' + href;\n"
        "    }\n"
        "    // 3. Password input\n"
        "    var passInput = document.querySelector('input[type=\"password\"][name=\"Passwd\"], input[type=\"password\"]');\n"
        "    if (passInput && isVis(passInput) && pass && !passInput.dataset.rolFilled) {\n"
        "      passInput.dataset.rolFilled = '1';\n"
        "      setInput(passInput, pass);\n"
        "      setTimeout(function(){ var b = document.querySelector('#passwordNext button, #passwordNext'); if (b) b.click(); }, 350);\n"
        "      return 'filled_pass:' + href;\n"
        "    }\n"
        "    // 4. TOTP 2FA pin input\n"
        "    var totpInput = document.querySelector('input#totpPin, input[name=\"totpPin\"], input[name=\"Pin\"]');\n"
        "    if (totpInput && isVis(totpInput) && otp && !totpInput.dataset.rolFilled) {\n"
        "      totpInput.dataset.rolFilled = '1';\n"
        "      setInput(totpInput, otp);\n"
        "      setTimeout(function(){ var b = document.querySelector('#totpNext button, #totpNext'); if (b) b.click(); }, 350);\n"
        "      return 'filled_totp:' + href;\n"
        "    }\n"
        "    return 'idle:' + href;\n"
        "  } catch(e) { return 'err:' + e; }\n"
        "})()",
        jsonEscapedString(email), jsonEscapedString(pass), jsonEscapedString(otp)
    ];

    [wv evaluateJavaScript:js completionHandler:^(id res, NSError *err) {
        if ([res isKindOfClass:[NSString class]]) {
            NSString *r = (NSString *)res;
            if (![r hasPrefix:@"idle:"]) {
                NSLog(@"[ROLSafariAuth] 🤖 AutoFill step: %@", r);
            }
            recordSafariStatus(r, url.absoluteString, email);
        }
    }];
}

static id hook_WKWebView_initWithFrameConfig(WKWebView *self, SEL _cmd, CGRect frame, WKWebViewConfiguration *config) {
    id ret = orig_WKWebView_initWithFrameConfig ? orig_WKWebView_initWithFrameConfig(self, _cmd, frame, config) : self;
    if (ret) {
        if (!s_trackedWebViews) s_trackedWebViews = [NSHashTable weakObjectsHashTable];
        [s_trackedWebViews addObject:ret];
        runCookieImportIfNeeded(nil);
    }
    return ret;
}

static WKNavigation *hook_WKWebView_loadRequest(WKWebView *self, SEL _cmd, NSURLRequest *request) {
    NSDictionary *cfg = loadSafariAccountConfig();
    NSString *gen = [cfg[@"gen"] isKindOfClass:[NSString class]] ? cfg[@"gen"] : @"";
    NSString *doneGen = [[NSUserDefaults standardUserDefaults] stringForKey:kImportedGenDefaults];
    NSString *host = [request.URL.host lowercaseString] ?: @"";
    if (cfg && gen.length > 0 && ![doneGen isEqualToString:gen] && isGoogleDomainString(host)) {
        WKWebView *weakSelf = self;
        NSURLRequest *reqCopy = [request copy];
        NSLog(@"[ROLSafariAuth] ⏳ Deferring loadRequest (%@) until Google cookies finish importing...", request.URL.absoluteString);
        runCookieImportIfNeeded(^{
            if (weakSelf && orig_WKWebView_loadRequest) {
                orig_WKWebView_loadRequest(weakSelf, @selector(loadRequest:), reqCopy);
            }
        });
        return nil;
    }
    return orig_WKWebView_loadRequest ? orig_WKWebView_loadRequest(self, _cmd, request) : nil;
}

__attribute__((constructor))
static void rolSafariAuthInit(void) {
    NSString *bundleId = [NSBundle mainBundle].bundleIdentifier ?: @"";
    NSLog(@"[ROLSafariAuth] 🚀 Loaded in %@", bundleId);

    Class wkCls = [WKWebView class];
    Method mInit = class_getInstanceMethod(wkCls, @selector(initWithFrame:configuration:));
    if (mInit) {
        orig_WKWebView_initWithFrameConfig = (id (*)(id, SEL, CGRect, WKWebViewConfiguration *))method_getImplementation(mInit);
        method_setImplementation(mInit, (IMP)hook_WKWebView_initWithFrameConfig);
    }
    Method mLoad = class_getInstanceMethod(wkCls, @selector(loadRequest:));
    if (mLoad) {
        orig_WKWebView_loadRequest = (WKNavigation *(*)(id, SEL, NSURLRequest *))method_getImplementation(mLoad);
        method_setImplementation(mLoad, (IMP)hook_WKWebView_loadRequest);
    }

    dispatch_async(dispatch_get_main_queue(), ^{
        runCookieImportIfNeeded(^{
            // Trigger initial import and auto-fill watcher
        });
        [NSTimer scheduledTimerWithTimeInterval:1.5 repeats:YES block:^(NSTimer * _Nonnull timer) {
            if (!s_trackedWebViews) return;
            for (WKWebView *wv in [s_trackedWebViews allObjects]) {
                runGoogleAutoFillOnWebView(wv);
            }
        }];
    });
}
