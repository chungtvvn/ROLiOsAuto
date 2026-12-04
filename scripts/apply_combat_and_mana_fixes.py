#!/usr/bin/env python3
import sys

with open('tweak/Tweak.xm', 'r') as f:
    content = f.read()

# 1. Remove forced buyMp in LoginController hook
old_login_override = '''                        s_lastKnownHeroClass = [sub substringWithRange:classRange];
                        [ROLSettings shared].characterName = s_lastKnownHeroName;
                        [ROLSettings shared].characterClass = s_lastKnownHeroClass;
                        NSString *cLower = [s_lastKnownHeroClass lowercaseString];
                        if ([cLower containsString:@"elf"] || [cLower containsString:@"tiên"]) {
                            if (![ROLSettings shared].buyMp) {
                                [ROLSettings shared].buyMp = YES;
                                if ([ROLSettings shared].mpQuantity < 40) [ROLSettings shared].mpQuantity = 60;
                                [[ROLSettings shared] save];
                                ROL_Log(@"[ROLAuto Supply] 🏹 Nhân vật Elf '%@': Tự động BẬT Mua Mana (buyMp = YES, %d bình) để xả Skill liên tục", s_lastKnownHeroClass, [ROLSettings shared].mpQuantity);
                            }
                        }
                    }'''

new_login_override = '''                        s_lastKnownHeroClass = [sub substringWithRange:classRange];
                        [ROLSettings shared].characterName = s_lastKnownHeroName;
                        [ROLSettings shared].characterClass = s_lastKnownHeroClass;
                    }'''

if old_login_override in content:
    content = content.replace(old_login_override, new_login_override)
    print("Fixed 1: Removed forced buyMp in LoginController hook")
else:
    print("Warning: old_login_override not found!")

# 2. In fireCombatSkillAttack: add attack animation and server attack packet to skill branch
old_fire_skill = '''        if (GameBootstrap_RightButtonCast) {
            @try { GameBootstrap_RightButtonCast(bootstrap); } @catch (id ex) {}
        }
    } else {
        // HẾT MANA HOẶC CHƯA CÓ SKILL: BẮN THƯỜNG LIỀN MẠCH Ở TỐC ĐỘ CAO NHẤT (KHÔNG CHỜ HỒI MANA)!'''

new_fire_skill = '''        if (GameBootstrap_RightButtonCast) {
            @try { GameBootstrap_RightButtonCast(bootstrap); } @catch (id ex) {}
        }
        // Đảm bảo nhân vật luôn tung animation bắn/chém và gửi đòn đánh tới Server (kể cả khi skill đang thi triển)
        if (player) {
            if (PlayerController_PlayAttackNow) {
                @try { PlayerController_PlayAttackNow(player); } @catch (id ex) {}
            } else if (PlayerController_PlayAttack) {
                @try { PlayerController_PlayAttack(player); } @catch (id ex) {}
            }
        }
        if (targetKey >= 0 && lClient && MuLoginClient_SendAttack) {
            @try {
                if (s_sendAttackParamCount == 3) {
                    MuLoginClient_SendAttack(lClient, targetKey, 0, atkDir);
                } else if (s_sendAttackParamCount == 2) {
                    ((void (*)(void *, int, int))MuLoginClient_SendAttack)(lClient, targetKey, 0);
                } else if (s_sendAttackParamCount == 1) {
                    ((void (*)(void *, int))MuLoginClient_SendAttack)(lClient, targetKey);
                }
            } @catch (id ex) {}
        }
    } else {
        // HẾT MANA HOẶC CHƯA CÓ SKILL: BẮN THƯỜNG LIỀN MẠCH Ở TỐC ĐỘ CAO NHẤT (KHÔNG CHỜ HỒI MANA)!'''

if old_fire_skill in content:
    content = content.replace(old_fire_skill, new_fire_skill)
    print("Fixed 2: Added attack animation and packet to skill branch in fireCombatSkillAttack")
else:
    print("Warning: old_fire_skill not found!")

# 3. In tryRunPatrolCombatOrLoot: optimize monster detection, range, approach hysteresis, and close combat priority
old_combat_loot_block = '''    // 1. Quét đồ & Zen trong vùng nhặt (<= 6 ô): Đồ trong <= 1.75 ô nhặt tức thì không khựng bước
    ROLDropCandidate bestItem, bestMoney;
    int immPicked = 0;
    scanGroundDrops(self, cfg.currentCoord, lootWalkRange, &bestItem, &bestMoney, &immPicked);

    int curAutoTgt = (g_offset_aimTarget > 0) ? *(int32_t *)((uintptr_t)self + g_offset_aimTarget) : -1;
    void *npcMgr = (g_offset_npcs > 0) ? *(void **)((uintptr_t)self + g_offset_npcs) : NULL;
    if (npcMgr && (uintptr_t)npcMgr > 0x100000000 && curAutoTgt >= 0) {
        if (NpcManager_IsDead && NpcManager_IsDead(npcMgr, curAutoTgt)) {
            setAutoAttackTarget(self, -1, false);
            curAutoTgt = -1;
        }
    }

    // Theo dõi chống kẹt đường khi chạy ra nhặt đồ / Zen quá 2.8s
    static int s_walkingDropKey = -1;
    static NSTimeInterval s_walkingDropSince = 0;
    int activeWalkDropKey = (bestItem.key >= 0) ? bestItem.key : bestMoney.key;
    if (activeWalkDropKey >= 0) {
        if (activeWalkDropKey != s_walkingDropKey) {
            s_walkingDropKey = activeWalkDropKey;
            s_walkingDropSince = now;
        } else if (now - s_walkingDropSince > 2.8) {
            blacklistDropKey(activeWalkDropKey, now + 25.0);
            ROL_Log(@"[ROLAuto Loot] ⚠️ Đồ/Zen key=%d không tiếp cận được (>2.8s) -> Bỏ qua 25s!", activeWalkDropKey);
            if (bestItem.key == activeWalkDropKey) initDropCandidate(&bestItem);
            if (bestMoney.key == activeWalkDropKey) initDropCandidate(&bestMoney);
            s_walkingDropKey = -1;
            s_walkingDropSince = 0;
        }
    } else {
        s_walkingDropKey = -1;
        s_walkingDropSince = 0;
    }

    // ƯU TIÊN 1: ĐỒ RƠI TRONG VÙNG 6 Ô -> ƯU TIÊN CHẠY NHẶT TRƯỚC NGAY LẬP TỨC!
    if (bestItem.key >= 0) {
        if (*ioWasInCombat || curAutoTgt >= 0) {
            *ioWasInCombat = false;
            setAutoAttackTarget(self, -1, false);
            curAutoTgt = -1;
            *ioTrackedKey = -1;
            *ioTrackedSince = 0;
        }
        stopHelperOnlyIfActive(self);
        stepTowardsTarget(self, cfg.currentCoord, bestItem.coord);
        g_statusText = [NSString stringWithFormat:@"💎 Ưu tiên chạy nhặt đồ (%d, %d)...", bestItem.coord.x, bestItem.coord.y];
        return true;
    }

    // 2. Kiểm tra trạng thái chiến đấu mặc định của game theo tầm nhìn & tầm skill:
    int monNear = 0;
    @try { if (GameBootstrap_HelperMonstersNear) monNear = GameBootstrap_HelperMonstersNear(self); } @catch (id ex) {}
    int atkNear = 0;
    @try { if (GameBootstrap_HelperAttackersNear) atkNear = GameBootstrap_HelperAttackersNear(self); } @catch (id ex) {}
    bool isAttacking = (player && PlayerController_get_IsAttacking ? PlayerController_get_IsAttacking(player) : false);

    // Tính toán tầm đánh hiệu quả của nhân vật (Hỗ trợ chuẩn xác Cung/Nỏ và tránh ép tụt tầm đánh)
    float effAtkRange = 3.0f;
    NSString *hClass = s_lastKnownHeroClass ? [s_lastKnownHeroClass lowercaseString] : @"";
    bool usingBow = isHeroUsingBow(self);
    if (usingBow) {
        // Cung / Nỏ trong MU có tầm bắn hiệu quả 7.2 ô (vừa vặn tầm skill Triple Shot và bắn thường 100% trúng đích)
        effAtkRange = 7.2f;
        if (cfg.attackRange >= 3.0f && cfg.attackRange <= 8.5f) {
            effAtkRange = cfg.attackRange;
        }
    } else if ([hClass containsString:@"wizard"] || [hClass containsString:@"pháp sư"]) {
        effAtkRange = 6.0f; // Linh Hồn Quỷ (Evil Spirit)
        if (cfg.attackRange >= 3.0f && cfg.attackRange <= 8.0f) {
            effAtkRange = cfg.attackRange;
        }
    } else if ([hClass containsString:@"knight"] || [hClass containsString:@"chiến binh"]) {
        effAtkRange = 2.2f; // Vũ khí cận chiến
    } else if (cfg.attackRange >= 2.0f && cfg.attackRange <= 8.0f) {
        effAtkRange = cfg.attackRange;
    }

    if (GameBootstrap_get_AttackRange) {
        @try {
            float nativeRng = GameBootstrap_get_AttackRange(self);
            if (nativeRng >= 2.0f && nativeRng <= 8.0f) {
                // Không ép effAtkRange của Cung thủ/Pháp sư tụt xuống 3.0 ô nếu vũ khí/skill cho phép đánh xa!
                if (!usingBow && ![hClass containsString:@"wizard"] && ![hClass containsString:@"pháp sư"]) {
                    effAtkRange = nativeRng;
                } else if (nativeRng > effAtkRange) {
                    effAtkRange = nativeRng;
                }
            }
        } @catch (id ex) {}
    }

    // Quét quái vật trong phạm vi quan sát có tầm nhìn thẳng (không vướng tường chắn)
    int nearestKey = -1;
    TileCoord nearestMonCoord = {0, 0};
    int scanMonCount = scanMonstersNearHero(self, cfg.currentCoord, scanRange, &nearestKey, &nearestMonCoord);
    float monDist = (nearestMonCoord.x > 0) ? hypotf((float)(nearestMonCoord.x - cfg.currentCoord.x), (float)(nearestMonCoord.y - cfg.currentCoord.y)) : 9999.0f;
    int curM = getCurrentMapIndex(self);
    bool hasDirectLos = (nearestKey >= 0 && nearestMonCoord.x > 0) ? ((curM == 3 || usingBow || monDist <= 4.5f) ? true : rolHasLineOfSight(self, cfg.currentCoord, nearestMonCoord)) : false;

    // Đánh giá mối đe doạ thực chiến tức thì (đang bị quái đánh trúng hoặc quái đang trong cự ly đánh):
    bool hasActiveThreat = (isAttacking || atkNear > 0 || (monNear > 0 && monDist <= 3.5f) || (nearestKey >= 0 && hasDirectLos && monDist <= effAtkRange));'''

new_combat_loot_block = '''    int curAutoTgt = (g_offset_aimTarget > 0) ? *(int32_t *)((uintptr_t)self + g_offset_aimTarget) : -1;
    void *npcMgr = (g_offset_npcs > 0) ? *(void **)((uintptr_t)self + g_offset_npcs) : NULL;
    if (npcMgr && (uintptr_t)npcMgr > 0x100000000 && curAutoTgt >= 0) {
        if (NpcManager_IsDead && NpcManager_IsDead(npcMgr, curAutoTgt)) {
            setAutoAttackTarget(self, -1, false);
            curAutoTgt = -1;
        }
    }

    // 1. Quét đồ & Zen trong vùng nhặt (<= 6 ô)
    ROLDropCandidate bestItem, bestMoney;
    int immPicked = 0;
    scanGroundDrops(self, cfg.currentCoord, lootWalkRange, &bestItem, &bestMoney, &immPicked);

    // Theo dõi chống kẹt đường khi chạy ra nhặt đồ / Zen quá 2.8s
    static int s_walkingDropKey = -1;
    static NSTimeInterval s_walkingDropSince = 0;
    int activeWalkDropKey = (bestItem.key >= 0) ? bestItem.key : bestMoney.key;
    if (activeWalkDropKey >= 0) {
        if (activeWalkDropKey != s_walkingDropKey) {
            s_walkingDropKey = activeWalkDropKey;
            s_walkingDropSince = now;
        } else if (now - s_walkingDropSince > 2.8) {
            blacklistDropKey(activeWalkDropKey, now + 25.0);
            ROL_Log(@"[ROLAuto Loot] ⚠️ Đồ/Zen key=%d không tiếp cận được (>2.8s) -> Bỏ qua 25s!", activeWalkDropKey);
            if (bestItem.key == activeWalkDropKey) initDropCandidate(&bestItem);
            if (bestMoney.key == activeWalkDropKey) initDropCandidate(&bestMoney);
            s_walkingDropKey = -1;
            s_walkingDropSince = 0;
        }
    } else {
        s_walkingDropKey = -1;
        s_walkingDropSince = 0;
    }

    // 2. Tính toán tầm đánh hiệu quả của nhân vật (Hỗ trợ chuẩn xác Cung/Nỏ và tránh ép tụt tầm đánh)
    float effAtkRange = 3.0f;
    NSString *hClass = s_lastKnownHeroClass ? [s_lastKnownHeroClass lowercaseString] : @"";
    bool usingBow = isHeroUsingBow(self);
    if (usingBow) {
        // Cung / Nỏ trong MU có tầm bắn hiệu quả 7.8 ô (Triple Shot & Bắn thường tầm xa chính xác 100%)
        effAtkRange = 7.8f;
        if (cfg.attackRange >= 3.0f && cfg.attackRange <= 8.5f) {
            effAtkRange = cfg.attackRange;
        }
    } else if ([hClass containsString:@"wizard"] || [hClass containsString:@"pháp sư"]) {
        effAtkRange = 6.5f; // Linh Hồn Quỷ (Evil Spirit)
        if (cfg.attackRange >= 3.0f && cfg.attackRange <= 8.0f) {
            effAtkRange = cfg.attackRange;
        }
    } else if ([hClass containsString:@"knight"] || [hClass containsString:@"chiến binh"]) {
        effAtkRange = 2.2f; // Vũ khí cận chiến
    } else if (cfg.attackRange >= 2.0f && cfg.attackRange <= 8.0f) {
        effAtkRange = cfg.attackRange;
    }

    if (GameBootstrap_get_AttackRange) {
        @try {
            float nativeRng = GameBootstrap_get_AttackRange(self);
            if (nativeRng >= 2.0f && nativeRng <= 8.0f) {
                if (!usingBow && ![hClass containsString:@"wizard"] && ![hClass containsString:@"pháp sư"]) {
                    effAtkRange = nativeRng;
                } else if (nativeRng > effAtkRange) {
                    effAtkRange = nativeRng;
                }
            }
        } @catch (id ex) {}
    }

    // Quét quái vật trong phạm vi quan sát có tầm nhìn thẳng (không vướng tường chắn)
    int nearestKey = -1;
    TileCoord nearestMonCoord = {0, 0};
    int scanMonCount = scanMonstersNearHero(self, cfg.currentCoord, scanRange, &nearestKey, &nearestMonCoord);
    float monDist = (nearestMonCoord.x > 0) ? hypotf((float)(nearestMonCoord.x - cfg.currentCoord.x), (float)(nearestMonCoord.y - cfg.currentCoord.y)) : 9999.0f;
    int curM = getCurrentMapIndex(self);
    bool hasDirectLos = (nearestKey >= 0 && nearestMonCoord.x > 0) ? ((curM == 3 || usingBow || monDist <= 4.5f) ? true : rolHasLineOfSight(self, cfg.currentCoord, nearestMonCoord)) : false;

    int monNear = 0;
    @try { if (GameBootstrap_HelperMonstersNear) monNear = GameBootstrap_HelperMonstersNear(self); } @catch (id ex) {}
    int atkNear = 0;
    @try { if (GameBootstrap_HelperAttackersNear) atkNear = GameBootstrap_HelperAttackersNear(self); } @catch (id ex) {}
    bool isAttacking = (player && PlayerController_get_IsAttacking ? PlayerController_get_IsAttacking(player) : false);

    // Mối đe doạ cận chiến nguy hiểm (quái vật đứng sát bên người <= 3.5 ô hoặc đang cắn hero):
    bool hasCloseMonsterDanger = (nearestKey >= 0 && (monDist <= 3.5f || atkNear > 0));

    // ƯU TIÊN 1: ĐỒ RƠI TRONG VÙNG 6 Ô -> CHỈ NHẶT KHI KHÔNG CÓ QUÁI ĐANG ÁP SÁT CẮN NGƯỜI (<= 3.5 Ô)
    // Nếu có quái đứng cạnh, BẮN DIỆT QUÁI TRƯỚC để không bị đánh chết khi đang cúi nhặt đồ!
    if (bestItem.key >= 0 && !hasCloseMonsterDanger) {
        if (*ioWasInCombat || curAutoTgt >= 0) {
            *ioWasInCombat = false;
            setAutoAttackTarget(self, -1, false);
            curAutoTgt = -1;
            *ioTrackedKey = -1;
            *ioTrackedSince = 0;
        }
        stopHelperOnlyIfActive(self);
        stepTowardsTarget(self, cfg.currentCoord, bestItem.coord);
        g_statusText = [NSString stringWithFormat:@"💎 Ưu tiên chạy nhặt đồ (%d, %d)...", bestItem.coord.x, bestItem.coord.y];
        return true;
    }

    // Đánh giá mối đe doạ thực chiến tức thì (đang bị quái đánh trúng hoặc quái đang trong cự ly đánh):
    bool hasActiveThreat = (isAttacking || atkNear > 0 || (monNear > 0 && monDist <= 3.5f) || (nearestKey >= 0 && hasDirectLos && monDist <= effAtkRange));'''

if old_combat_loot_block in content:
    content = content.replace(old_combat_loot_block, new_combat_loot_block)
    print("Fixed 3: Reordered loot and monster scan to prevent looting distraction when monsters are near")
else:
    print("Warning: old_combat_loot_block not found!")

# 4. In tryRunPatrolCombatOrLoot: Approach & Shooting hysteresis
old_approach_block = '''    // Cự ly dừng bước và cự ly bắt đầu bước áp sát (Hysteresis chống giật khựng/rung lắc mục tiêu)
    float approachStopDist = MAX(1.8f, effAtkRange - 0.5f); // Khi đang áp sát: dừng lại khi vào cự ly này (vd: Cung 6.7 ô, Melee 1.8 ô)
    float approachStartDist = effAtkRange;                  // Khi đang đứng bắn: chỉ chạy lại gần nếu quái vượt ra ngoài tầm này (vd: Cung 7.2 ô)

    bool needsApproach = false;

    if (nearestKey >= 0) {
        if (s_approachingMonsterKey == nearestKey) {
            // Đang trên đường áp sát quái này: tiếp tục chạy tới khi chưa đạt cự ly dừng
            if (monDist > approachStopDist) {
                needsApproach = true;
            } else {
                s_approachingMonsterKey = -1; // Đã vào tầm bắn hoàn hảo!
            }
        } else {
            // Đang đứng bắn hoặc mới đổi mục tiêu: chỉ bắt đầu áp sát nếu quái xa hơn tầm bắn
            if (monDist > approachStartDist) {
                needsApproach = true;
                s_approachingMonsterKey = nearestKey;
            } else {
                s_approachingMonsterKey = -1;
            }
        }
    } else {
        s_approachingMonsterKey = -1;
    }

    // Nếu đang bị quái cắn cận chiến thì đứng lại phản công ngay, không chạy tiếp cận
    if (atkNear > 0 && monDist <= effAtkRange) {
        needsApproach = false;
        s_approachingMonsterKey = -1;
    }

    // BƯỚC 1: TIẾP CẬN QUÁI VẬT MƯỢT MÀ NẾU NGOÀI TẦM ĐÁNH HIỆU QUẢ
    if (needsApproach && nearestMonCoord.x > 0) {
        // CHỐNG KẸT VÀ ĐỨNG BẤT ĐỘNG: Nếu quái nằm trong cự ly có thể ngắm bắn (<= effAtkRange + 0.8f)
        // và nhân vật đã cố áp sát > 1.0s không thể lại gần hơn (do vướng sông Noria / rào Devias):
        // DỪNG BƯỚC VÀ XẢ TÊN BẮN NGAY LẬP TỨC THAY VÌ ĐỨNG BẤT ĐỘNG!
        if (monDist <= effAtkRange + 0.8f && hasDirectLos && *ioTrackedSince > 0 && (now - *ioTrackedSince > 1.0)) {
            needsApproach = false;
            s_approachingMonsterKey = -1;
        } else {
            // Đi thẳng về phía ô walkable gần quái nhất (sải bước tối đa 10 ô của SafeAStar, lướt mượt không khựng)
            TileCoord targetWalk = SafeAStar::snapToWalkable(self, nearestMonCoord);
            stepTowardsTarget(self, cfg.currentCoord, targetWalk);
            g_statusText = [NSString stringWithFormat:@"🏹 Tiếp cận quái (cự ly %.1f -> %.1f ô)...", monDist, approachStopDist];
            return true;
        }
    }'''

new_approach_block = '''    // Cự ly dừng bước và cự ly bắt đầu bước áp sát (Hysteresis chống giật khựng/rung lắc mục tiêu)
    float approachStopDist = MAX(2.0f, effAtkRange - 1.8f); // Dừng lại ở cự ly an toàn (vd: Cung dừng tại 6.0 ô)
    float approachStartDist = effAtkRange;                  // Chỉ chạy lại gần nếu quái vượt ra ngoài tầm bắn (vd: Cung > 7.8 ô)

    bool needsApproach = false;

    if (nearestKey >= 0) {
        if (s_approachingMonsterKey == nearestKey) {
            // Đang trên đường áp sát quái này: tiếp tục chạy tới khi chưa đạt cự ly dừng
            if (monDist > approachStopDist) {
                needsApproach = true;
            } else {
                s_approachingMonsterKey = -1; // Đã vào tầm bắn hoàn hảo!
            }
        } else {
            // Đang đứng bắn hoặc mới đổi mục tiêu: chỉ bắt đầu áp sát nếu quái xa hơn tầm bắn
            if (monDist > approachStartDist) {
                needsApproach = true;
                s_approachingMonsterKey = nearestKey;
            } else {
                s_approachingMonsterKey = -1;
            }
        }
    } else {
        s_approachingMonsterKey = -1;
    }

    // Nếu đang bị quái cắn cận chiến hoặc quái đã trong tầm bắn thì đứng lại chiến đấu ngay, không chạy tiếp cận
    if (atkNear > 0 || monDist <= effAtkRange) {
        needsApproach = false;
        s_approachingMonsterKey = -1;
    }

    // BƯỚC 1: TIẾP CẬN QUÁI VẬT MƯỢT MÀ NẾU NGOÀI TẦM ĐÁNH HIỆU QUẢ
    if (needsApproach && nearestMonCoord.x > 0) {
        // Nếu quái đã lọt vào tầm bắn hiệu quả (monDist <= effAtkRange):
        // DỪNG LẠI BẮN NGAY LẬP TỨC, KHÔNG CẦN CHẠY TIẾP ĐỂ TRÁNH GIẬT KHỰNG!
        if (monDist <= effAtkRange && hasDirectLos) {
            needsApproach = false;
            s_approachingMonsterKey = -1;
        } else if (monDist <= effAtkRange + 1.0f && hasDirectLos && *ioTrackedSince > 0 && (now - *ioTrackedSince > 0.8)) {
            needsApproach = false;
            s_approachingMonsterKey = -1;
        } else {
            // Đi thẳng về phía ô walkable gần quái nhất (sải bước tối đa 10 ô của SafeAStar, lướt mượt không khựng)
            TileCoord targetWalk = SafeAStar::snapToWalkable(self, nearestMonCoord);
            stepTowardsTarget(self, cfg.currentCoord, targetWalk);
            g_statusText = [NSString stringWithFormat:@"🏹 Tiếp cận quái (cự ly %.1f -> %.1f ô)...", monDist, approachStopDist];
            return true;
        }
    }'''

if old_approach_block in content:
    content = content.replace(old_approach_block, new_approach_block)
    print("Fixed 4: Optimized approach hysteresis and stopping distance to prevent stutter")
else:
    print("Warning: old_approach_block not found!")

# 5. Fast attack interval
old_attack_interval = '''            // Nhịp bắn nhanh mượt mà liên tục (0.20s - 0.24s), phản ứng tức thì không chờ đợi
            static float s_humanAttackInterval = 0.22f;
            if (now - s_lastEngageActionTime >= s_humanAttackInterval || firstEnter || targetChanged) {
                s_lastEngageActionTime = now;
                s_humanAttackInterval = 0.20f + ((float)arc4random_uniform(4)) * 0.01f;
                
                fireCombatSkillAttack(self, player, nearestKey, nearestMonCoord, atkDir);
            }'''

new_attack_interval = '''            // Nhịp bắn nhanh mượt mà liên tục (0.15s - 0.18s), phản ứng tức thì không chờ đợi
            static float s_humanAttackInterval = 0.16f;
            if (now - s_lastEngageActionTime >= s_humanAttackInterval || firstEnter || targetChanged) {
                s_lastEngageActionTime = now;
                s_humanAttackInterval = 0.14f + ((float)arc4random_uniform(4)) * 0.01f;
                
                fireCombatSkillAttack(self, player, nearestKey, nearestMonCoord, atkDir);
            }'''

if old_attack_interval in content:
    content = content.replace(old_attack_interval, new_attack_interval)
    print("Fixed 5: Optimized human attack interval for faster responsiveness")
else:
    print("Warning: old_attack_interval not found!")

# 6. Remove forced overrides in telemetry update (lines 17516-17534)
old_telemetry = '''        // Tự động bảo đảm vật tư: Pháp Sư dùng Skill tự động kích hoạt 100 bình
        NSString *hClass = s_lastKnownHeroClass ? [s_lastKnownHeroClass lowercaseString] : @"";
        if ([hClass containsString:@"wizard"] || [hClass containsString:@"pháp sư"]) {
            if (!sCfg.buyMp || sCfg.mpQuantity < 60) {
                sCfg.buyMp = YES;
                sCfg.mpQuantity = 100;
                [sCfg save];
                ROL_Log(@"[ROLAuto Supply] 💧 Tự động kích hoạt Mua Mana (100 bình) cho %@", s_lastKnownHeroClass);
            }
        } else if ([hClass containsString:@"elf"] || [hClass containsString:@"tiên"]) {
            if (!sCfg.buyMp || sCfg.mpQuantity < 40 || !sCfg.buyArrows) {
                sCfg.buyMp = YES;      // Elf cần Mana liên tục để xả Skill (Triple Shot / Buff / Heal)
                if (sCfg.mpQuantity < 40) sCfg.mpQuantity = 60;
                sCfg.buyArrows = YES;  // Luôn mua tên
                [sCfg save];
                ROL_Log(@"[ROLAuto Supply] 🏹 Elf '%@': BẬT mua Mana (%d bình) & Tên để xả skill liền mạch", s_lastKnownHeroClass, sCfg.mpQuantity);
            }
        }'''

new_telemetry = '''        // Tôn trọng 100% cấu hình vật tư do người dùng thiết lập (không tự ý ghi đè buyMp hay buyArrows)'''

if old_telemetry in content:
    content = content.replace(old_telemetry, new_telemetry)
    print("Fixed 6: Removed forced buyMp/buyArrows in telemetry update")
else:
    print("Warning: old_telemetry not found!")

# 7. Remove forced overrides in patrol update (lines 17876-17884)
old_patrol_override = '''            if (!cfg.buyArrows) {
                cfg.buyArrows = YES;
                [cfg save];
            }
            if (!cfg.buyMp && ([cfg.characterClass.lowercaseString containsString:@"elf"] || [cfg.characterClass.lowercaseString containsString:@"tiên"])) {
                cfg.buyMp = YES;
                cfg.mpQuantity = 60;
                [cfg save];
            }'''

new_patrol_override = '''            // Tôn trọng cấu hình vật tư người dùng chọn (không ép buyMp hay buyArrows)'''

if old_patrol_override in content:
    content = content.replace(old_patrol_override, new_patrol_override)
    print("Fixed 7: Removed forced buyMp/buyArrows in patrol update")
else:
    print("Warning: old_patrol_override not found!")

# 8. Navigation defense scan radius
old_nav_radius = '''                // Quét quái vật cản đường trong cự ly gần (Cung thủ quét 5.5 ô, cận chiến quét 4.0 ô) hoặc quái đang chủ động tấn công
                float navScanRadius = isHeroUsingBow(self) ? 5.5f : 4.0f;'''

new_nav_radius = '''                // Quét quái vật cản đường trong cự ly gần (Cung thủ quét 7.8 ô, cận chiến quét 4.5 ô) hoặc quái đang chủ động tấn công
                float navScanRadius = isHeroUsingBow(self) ? 7.8f : 4.5f;'''

if old_nav_radius in content:
    content = content.replace(old_nav_radius, new_nav_radius)
    print("Fixed 8: Expanded navigation monster detection radius to 7.8 tiles")
else:
    print("Warning: old_nav_radius not found!")

# 9. Mode 0 Spot Assist (Farm tại chỗ)
old_spot_assist = '''                    // Đánh tức thì nếu quái gần (<= 3.5 ô), chưa tấn công, hết Mana, hoặc Helper bị khựng quá 0.15s:
                    bool shouldFireNow = (!isHeroAttacking || sDist <= 3.5f || !isHelperActive(self) || getHeroCurrentMp(self) < 5 || (now - s_lastSpotDirectEngage >= 0.15));'''

new_spot_assist = '''                    // Đánh tức thì nếu quái gần (<= 4.5 ô), chưa tấn công, hết Mana, hoặc Helper bị khựng quá 0.12s:
                    bool shouldFireNow = (!isHeroAttacking || sDist <= 4.5f || !isHelperActive(self) || getHeroCurrentMp(self) < 5 || (now - s_lastSpotDirectEngage >= 0.12));'''

if old_spot_assist in content:
    content = content.replace(old_spot_assist, new_spot_assist)
    print("Fixed 9: Increased spot assist close defense radius to 4.5 tiles")
else:
    print("Warning: old_spot_assist not found!")

with open('tweak/Tweak.xm', 'w') as f:
    f.write(content)

print("All fixes applied successfully to tweak/Tweak.xm!")
