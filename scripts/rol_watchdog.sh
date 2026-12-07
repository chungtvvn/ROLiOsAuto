#!/bin/sh
# ==============================================================================
# ROL Watchdog Daemon - Giám sát & Tự Động Khởi Chạy Lại Realm of Legends
# Tự động phát hiện crash, kẹt màn hình login, hoặc freeze heartbeat > 90s
# QUY TẮC:
#   - Gặp "Server is under development" -> thoát hẳn, nghỉ random 15-20 phút
#   - Login thất bại 2 lần liên tiếp -> thoát hẳn, nghỉ random 15-20 phút
# ==============================================================================

export PATH="/var/jb/usr/bin:/var/jb/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

FLAG_FILE="/private/var/tmp/rol_watchdog_enabled"
LOG_FILE="/private/var/tmp/rol_watchdog.log"
PID_FILE="/private/var/tmp/rol_watchdog.pid"
FAIL_COUNT_FILE="/private/var/tmp/rol_login_fail_count"
COOLDOWN_FILE="/private/var/tmp/rol_login_cooldown.json"
APP_BUNDLE="app.realmoflegends.game"
PROTECT_FILE="/private/var/tmp/rol_stationary_protect"

echo "$$" > "$PID_FILE"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] Đã khởi động dịch vụ Watchdog (PID: $$)" >> "$LOG_FILE"

LOGIN_START_TIME=0
DOCS_DIR=""
LOGIN_FAIL_COUNT=0
[ -f "$FAIL_COUNT_FILE" ] && LOGIN_FAIL_COUNT=$(cat "$FAIL_COUNT_FILE" 2>/dev/null | tr -d '\r\n ')
case "$LOGIN_FAIL_COUNT" in
    ''|*[!0-9]*) LOGIN_FAIL_COUNT=0 ;;
esac

find_docs_dir() {
    if [ -n "$DOCS_DIR" ] && [ -d "$DOCS_DIR" ] && [ -f "$DOCS_DIR/rol_heartbeat" ]; then
        return
    fi
    NEWEST_HB=$(ls -t /var/mobile/Containers/Data/Application/*/Documents/rol_heartbeat 2>/dev/null | head -n 1)
    if [ -n "$NEWEST_HB" ]; then
        DOCS_DIR=$(dirname "$NEWEST_HB")
        return
    fi
    FOUND=$(find /var/mobile/Containers/Data/Application -maxdepth 3 \( -name "rol_selected_server.conf" -o -name "rol_relogin.conf" -o -name "rol_in_game" -o -name "rol_heartbeat" \) 2>/dev/null | head -n 1)
    if [ -n "$FOUND" ]; then
        DOCS_DIR=$(dirname "$FOUND")
    fi
}

# Đọc trạng thái rol_in_game từ cả Preferences / tmp / Documents (chống sandbox hoặc thiếu quyền đọc container)
read_in_game_flag() {
    for P in "$DOCS_DIR/rol_in_game" "/var/mobile/Library/Preferences/rol_in_game" "/private/var/tmp/rol_in_game"; do
        if [ -n "$P" ] && [ -f "$P" ]; then
            V=$(cat "$P" 2>/dev/null | tr -d '\r\n ')
            if [ "$V" = "1" ]; then
                echo "1"
                return
            fi
        fi
    done
    echo "0"
}

# Đọc timestamp heartbeat mới nhất từ Documents / Preferences / tmp
read_latest_heartbeat() {
    BEST_HB=0
    for P in "$DOCS_DIR/rol_heartbeat" "/var/mobile/Library/Preferences/rol_heartbeat" "/private/var/tmp/rol_heartbeat"; do
        if [ -n "$P" ] && [ -f "$P" ]; then
            V=$(cat "$P" 2>/dev/null | tr -d '\r\n ')
            case "$V" in
                ''|*[!0-9]*) ;;
                *) [ "$V" -gt "$BEST_HB" ] && BEST_HB="$V" ;;
            esac
        fi
    done
    echo "$BEST_HB"
}

# Xóa sạch tín hiệu phiên cũ và khôi phục độ sáng màn hình (tránh kẹt màn đen 0% khi khởi động lại game)
clear_game_session_signals() {
    [ -n "$DOCS_DIR" ] && rm -f "$DOCS_DIR/rol_in_game" "$DOCS_DIR/rol_heartbeat" 2>/dev/null
    echo "0" > "/var/mobile/Library/Preferences/rol_in_game" 2>/dev/null
    echo "0" > "/private/var/tmp/rol_in_game" 2>/dev/null
    rm -f "/var/mobile/Library/Preferences/rol_heartbeat" "/private/var/tmp/rol_heartbeat" 2>/dev/null
    echo "0" > "/var/mobile/Library/Preferences/rol_auto_dim_active" 2>/dev/null
    echo "0" > "/private/var/tmp/rol_auto_dim_active" 2>/dev/null
}

# Dọn bớt file stackshot / gpuEvent cũ trong CrashReporter (giữ 6 bản mới nhất để tránh đầy hàng chục MB ổ cứng)
prune_old_crash_logs() {
    ls -t /var/mobile/Library/Logs/CrashReporter/stacks-*.ips 2>/dev/null | tail -n +7 | xargs rm -f 2>/dev/null || true
    ls -t /var/mobile/Library/Logs/CrashReporter/gpuEvent-RealmofLegends-*.ips 2>/dev/null | tail -n +7 | xargs rm -f 2>/dev/null || true
}

# Đọc cooldown_until (Unix timestamp) từ file JSON nếu có
get_existing_cooldown_until() {
    CD_SRC=""
    if [ -f "$COOLDOWN_FILE" ]; then
        CD_SRC="$COOLDOWN_FILE"
    elif [ -n "$DOCS_DIR" ] && [ -f "$DOCS_DIR/rol_login_cooldown.json" ]; then
        CD_SRC="$DOCS_DIR/rol_login_cooldown.json"
    fi
    if [ -z "$CD_SRC" ]; then
        echo "0"
        return
    fi
    VAL=$(sed -n 's/.*"cooldown_until"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$CD_SRC" 2>/dev/null | head -n 1)
    case "$VAL" in
        ''|*[!0-9]*) echo "0" ;;
        *) echo "$VAL" ;;
    esac
}

# Sinh thời gian nghỉ ngẫu nhiên 15-20 phút (900s đến 1200s)
random_cooldown_15_20() {
    RAND_VAL=$(od -An -N2 -tu2 /dev/urandom 2>/dev/null | tr -d ' ')
    case "$RAND_VAL" in
        ''|*[!0-9]*) RAND_VAL=$(date +%s) ;;
    esac
    echo $((900 + (RAND_VAL % 301)))
}

# Thực hiện nghỉ cooldown hoàn toàn (game đã tắt hẳn), cập nhật JSON mỗi 5s rồi mở lại game
run_cooldown_sleep() {
    CD_TOTAL="$1"
    CD_REASON="$2"
    CD_FAILS="$3"

    # Đảm bảo thoát app game hoàn toàn
    killall -9 RealmofLegends 2>/dev/null
    find_docs_dir
    if [ -n "$DOCS_DIR" ]; then
        rm -f "$DOCS_DIR/rol_in_game" "$DOCS_DIR/rol_login_fail" 2>/dev/null
    fi
    rm -f "/private/var/tmp/rol_login_fail" 2>/dev/null

    NOW_TS=$(date +%s)
    END_TS=$((NOW_TS + CD_TOTAL))
    MIN=$((CD_TOTAL / 60))
    SEC=$((CD_TOTAL % 60))

    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⏳ Đã thoát game hoàn toàn (lý do: ${CD_REASON}). Tạm dừng ${CD_TOTAL}s (~${MIN} phút ${SEC} giây) trước khi mở lại..." >> "$LOG_FILE"

    while true; do
        NOW_TS=$(date +%s)
        REMAINING=$((END_TS - NOW_TS))
        if [ "$REMAINING" -le 0 ]; then
            break
        fi
        if [ ! -f "$FLAG_FILE" ]; then
            echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] Watchdog đã bị tắt, dừng thời gian chờ." >> "$LOG_FILE"
            rm -f "$COOLDOWN_FILE" 2>/dev/null
            [ -n "$DOCS_DIR" ] && rm -f "$DOCS_DIR/rol_login_cooldown.json" 2>/dev/null
            return
        fi
        JSON_STR="{\"in_cooldown\": true, \"reason\": \"${CD_REASON}\", \"fail_count\": ${CD_FAILS}, \"remaining_seconds\": ${REMAINING}, \"total_seconds\": ${CD_TOTAL}, \"cooldown_until\": ${END_TS}}"
        echo "$JSON_STR" > "$COOLDOWN_FILE"
        chmod 0666 "$COOLDOWN_FILE" 2>/dev/null
        if [ -n "$DOCS_DIR" ] && [ -d "$DOCS_DIR" ]; then
            echo "$JSON_STR" > "$DOCS_DIR/rol_login_cooldown.json"
        fi
        sleep 5
    done

    rm -f "$COOLDOWN_FILE" "/private/var/tmp/rol_login_fail" 2>/dev/null
    [ -n "$DOCS_DIR" ] && rm -f "$DOCS_DIR/rol_login_cooldown.json" "$DOCS_DIR/rol_login_fail" 2>/dev/null
    clear_game_session_signals
    prune_old_crash_logs

    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🔔 Đã kết thúc thời gian nghỉ ${MIN}m ${SEC}s (${CD_REASON})! Clear RAM và mở game thử login lại..." >> "$LOG_FILE"
    LOGIN_FAIL_COUNT=0
    echo "0" > "$FAIL_COUNT_FILE"
    /var/jb/usr/bin/rol_sysproxy --clear-ram >/dev/null 2>&1 || true

    uiopen --bundleid "$APP_BUNDLE"
    sleep 4
    if ! killall -0 RealmofLegends 2>/dev/null; then
        uiopen --bundleid "$APP_BUNDLE"
    fi
    LOGIN_START_TIME=$(date +%s)
    sleep 15
}

handle_login_failure() {
    if [ -f "$PROTECT_FILE" ]; then
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🛡️ Chế độ bảo vệ cắm bãi/Level cao đang BẬT -> Bỏ qua thoát game & login cooldown." >> "$LOG_FILE"
        return
    fi

    find_docs_dir

    # Đọc lý do báo lỗi từ Tweak trước khi xóa file
    FAIL_REASON=""
    if [ -n "$DOCS_DIR" ] && [ -f "$DOCS_DIR/rol_login_fail" ]; then
        FAIL_REASON=$(cat "$DOCS_DIR/rol_login_fail" 2>/dev/null | tr -d '\r\n ')
    elif [ -f "/private/var/tmp/rol_login_fail" ]; then
        FAIL_REASON=$(cat "/private/var/tmp/rol_login_fail" 2>/dev/null | tr -d '\r\n ')
    fi

    # 1. Thoát app game hoàn toàn
    killall -9 RealmofLegends 2>/dev/null
    if [ -n "$DOCS_DIR" ]; then
        rm -f "$DOCS_DIR/rol_login_fail" 2>/dev/null
    fi
    rm -f "/private/var/tmp/rol_login_fail" 2>/dev/null
    clear_game_session_signals

    # 2. Kiểm tra nếu gặp "Server bảo trì", "nghỉ định kỳ 2-5h" hoặc yêu cầu cooldown bắt buộc từ Tweak
    if [ "$FAIL_REASON" = "scheduled_rest" ]; then
        NOW_TS=$(date +%s)
        EXIST_UNTIL=$(get_existing_cooldown_until)
        COOLDOWN=$((EXIST_UNTIL - NOW_TS))
        if [ "$COOLDOWN" -lt 60 ] || [ "$COOLDOWN" -gt 4200 ]; then
            RAND=$(od -An -N2 -tu2 /dev/urandom 2>/dev/null | tr -d ' ')
            [ -z "$RAND" ] && RAND=$$
            COOLDOWN=$((120 + (RAND % 781)))
        fi
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ☕ Nghỉ định kỳ chống bot (scheduled_rest): ${COOLDOWN}s..." >> "$LOG_FILE"
        run_cooldown_sleep "$COOLDOWN" "$FAIL_REASON" 0
        return
    fi

    if [ "$FAIL_REASON" = "server_maintenance" ] || [ "$FAIL_REASON" = "server_under_development" ] || [ "$FAIL_REASON" = "force_cooldown" ]; then
        NOW_TS=$(date +%s)
        EXIST_UNTIL=$(get_existing_cooldown_until)
        COOLDOWN=$((EXIST_UNTIL - NOW_TS))
        if [ "$FAIL_REASON" = "server_maintenance" ]; then
            if [ "$COOLDOWN" -lt 60 ] || [ "$COOLDOWN" -gt 4200 ]; then
                RAND=$(od -An -N2 -tu2 /dev/urandom 2>/dev/null | tr -d ' ')
                [ -z "$RAND" ] && RAND=$$
                COOLDOWN=$((600 + (RAND % 301)))
            fi
        elif [ "$COOLDOWN" -lt 60 ] || [ "$COOLDOWN" -gt 1500 ]; then
            COOLDOWN=$(random_cooldown_15_20)
        fi
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🛠️ Nhận tín hiệu nghỉ dài từ Tweak (lý do: ${FAIL_REASON})!" >> "$LOG_FILE"
        run_cooldown_sleep "$COOLDOWN" "$FAIL_REASON" 2
        return
    fi

    LOGIN_FAIL_COUNT=$((LOGIN_FAIL_COUNT + 1))
    echo "$LOGIN_FAIL_COUNT" > "$FAIL_COUNT_FILE"

    # 3. Kiểm tra nếu thất bại từ lần thứ 2 trở lên -> nghỉ random 15-20 phút (900-1200s)
    if [ "$LOGIN_FAIL_COUNT" -ge 2 ]; then
        COOLDOWN=$(random_cooldown_15_20)
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🛑 PHÁT HIỆN LOGIN THẤT BẠI LẦN $LOGIN_FAIL_COUNT LIÊN TIẾP!" >> "$LOG_FILE"
        run_cooldown_sleep "$COOLDOWN" "login_failed_2x" "$LOGIN_FAIL_COUNT"
        return
    else
        echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Login thất bại lần $LOGIN_FAIL_COUNT! Tạm nghỉ 35s để server giải phóng socket cũ..." >> "$LOG_FILE"
        sleep 35
    fi

    # Clear RAM trước khi mở lại game
    /var/jb/usr/bin/rol_sysproxy --clear-ram >/dev/null 2>&1 || true
    # Mở lại game qua uiopen
    uiopen --bundleid "$APP_BUNDLE"
    LOGIN_START_TIME=$(date +%s)
    sleep 15
}

LAST_HANDLED_GPU_IPS=$(ls -t /var/mobile/Library/Logs/CrashReporter/gpuEvent-RealmofLegends-*.ips 2>/dev/null | head -n 1)
FREEZE_RESTART_WIN_START=0
FREEZE_RESTART_COUNT=0

get_file_mtime() {
    FPATH="$1"
    [ -f "$FPATH" ] || { echo 0; return; }
    MT=$(stat -c %Y "$FPATH" 2>/dev/null | head -n 1 | tr -d '\r\n ')
    case "$MT" in
        ''|*[!0-9]*)
            MT=$(stat -f %m "$FPATH" 2>/dev/null | head -n 1 | tr -d '\r\n ')
            ;;
    esac
    case "$MT" in
        ''|*[!0-9]*) echo 0 ;;
        *) echo "$MT" ;;
    esac
}

while true; do
    # 0. Kiểm tra cờ bảo vệ Cắm bãi 1 chỗ / Level cao: TUYỆT ĐỐI KHÔNG CAN THIỆP VÀO GAME
    if [ -f "$PROTECT_FILE" ]; then
        sleep 10
        continue
    fi

    WD_ENABLED=0
    if [ -f "$FLAG_FILE" ]; then
        WD_VAL=$(cat "$FLAG_FILE" 2>/dev/null | tr -d '\r\n ')
        [ "$WD_VAL" = "1" ] && WD_ENABLED=1
    else
        # Fallback: trên một số thiết bị sandbox chặn game ghi vào /private/var/tmp/rol_watchdog_enabled,
        # hoặc /private/var/tmp bị xóa sau reboot -> kiểm tra rol_relogin.conf (kể cả trong Documents của game)
        find_docs_dir
        for RCONF in "${DOCS_DIR}/rol_relogin.conf" "/private/var/tmp/rol_relogin.conf" "/var/mobile/Library/Preferences/rol_relogin.conf"; do
            if [ -n "$RCONF" ] && [ -f "$RCONF" ]; then
                RVAL=$(cat "$RCONF" 2>/dev/null | tr -d '\r\n ')
                if [ "$RVAL" = "1" ] || [ "$RVAL" = "true" ]; then
                    WD_ENABLED=1
                    echo "1" > "$FLAG_FILE" 2>/dev/null && chmod 0666 "$FLAG_FILE" 2>/dev/null
                    echo "1" > "/var/mobile/Library/Preferences/rol_relogin.conf" 2>/dev/null && chmod 0666 "/var/mobile/Library/Preferences/rol_relogin.conf" 2>/dev/null
                    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🔄 Khôi phục cờ Watchdog=1 từ $RCONF" >> "$LOG_FILE"
                    break
                elif [ "$RVAL" = "0" ] || [ "$RVAL" = "false" ]; then
                    break
                fi
            fi
        done
    fi

    if [ "$WD_ENABLED" -eq 1 ]; then
        NOW=$(date +%s)
        find_docs_dir

        # 0.5. Kiểm tra nếu đang có file cooldown còn hiệu lực -> tiếp tục ngủ đủ 15-20 phút, KHÔNG mở game sớm!
        EXIST_UNTIL=$(get_existing_cooldown_until)
        if [ "$EXIST_UNTIL" -gt "$NOW" ]; then
            REM_CD=$((EXIST_UNTIL - NOW))
            if [ "$REM_CD" -le 1500 ]; then
                echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⏳ Phát hiện cooldown còn ${REM_CD}s từ file cấu hình -> giữ game đóng cho đến khi hết giờ!" >> "$LOG_FILE"
                run_cooldown_sleep "$REM_CD" "resumed_cooldown" 2
                continue
            fi
        fi

        # 1. Kiểm tra cờ báo lỗi từ Tweak trong game
        TWEAK_FAIL=0
        if [ -n "$DOCS_DIR" ] && [ -f "$DOCS_DIR/rol_login_fail" ]; then
            TWEAK_FAIL=1
        elif [ -f "/private/var/tmp/rol_login_fail" ]; then
            TWEAK_FAIL=1
        fi

        if [ "$TWEAK_FAIL" -eq 1 ]; then
            echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Nhận được tín hiệu login thất bại từ Tweak game!" >> "$LOG_FILE"
            handle_login_failure
            continue
        fi

        # 2. Kiểm tra tiến trình game có đang chạy không
        if ! killall -0 RealmofLegends 2>/dev/null; then
            IN_GAME=$(read_in_game_flag)

            # Nếu game bị tắt trong lúc CHƯA vào được trong game -> Tính là thất bại login!
            if [ "$IN_GAME" != "1" ]; then
                echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Game bị terminated/crash khi chưa vào được trong game!" >> "$LOG_FILE"
                handle_login_failure
                continue
            else
                # Game đang chơi bình thường rồi bị crash -> Tạm chờ 25s để server giải phóng socket cũ
                echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Game bị crash khi đang chơi bình thường! Tạm nghỉ 25s để server giải phóng socket cũ..." >> "$LOG_FILE"
                LOGIN_FAIL_COUNT=0
                echo "0" > "$FAIL_COUNT_FILE"
                clear_game_session_signals
                prune_old_crash_logs
                sleep 25
                /var/jb/usr/bin/rol_sysproxy --clear-ram >/dev/null 2>&1 || true
                uiopen --bundleid "$APP_BUNDLE"
                LOGIN_START_TIME=$(date +%s)
                sleep 20
                continue
            fi
        fi

        # 3. Game đang chạy -> Kiểm tra trạng thái trong game
        IN_GAME=$(read_in_game_flag)

        if [ "$IN_GAME" != "1" ]; then
            # Đang ở màn hình đăng nhập / nạp game
            if [ "$LOGIN_START_TIME" -eq 0 ]; then
                LOGIN_START_TIME=$NOW
            fi

            ELAPSED=$((NOW - LOGIN_START_TIME))
            if [ "$ELAPSED" -gt 300 ]; then
                echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Kẹt màn hình login quá ${ELAPSED}s (> 300s / 5 phút)!" >> "$LOG_FILE"
                handle_login_failure
                continue
            fi
        else
            # ĐÃ VÀO TRONG GAME THÀNH CÔNG!
            if [ "$LOGIN_FAIL_COUNT" -ne 0 ]; then
                LOGIN_FAIL_COUNT=0
                echo "0" > "$FAIL_COUNT_FILE"
                rm -f "$COOLDOWN_FILE" 2>/dev/null
                [ -n "$DOCS_DIR" ] && rm -f "$DOCS_DIR/rol_login_cooldown.json" 2>/dev/null
            fi
            LOGIN_START_TIME=0

            # 4. Kiểm tra Heartbeat khi đang trong game (nếu game bị freeze cứng thread > 50s hoặc GPU fault BIF0!)
            if [ -f "$PROTECT_FILE" ]; then
                sleep 5
                continue
            fi
            HB_DIFF=0
            HB=$(read_latest_heartbeat)
            if [ "$HB" -gt 0 ] 2>/dev/null; then
                HB_DIFF=$((NOW - HB))
            fi

            # Kiểm tra lỗi GPU Reset / BIF0 page fault (gpuEvent-RealmofLegends-*.ips) mới phát sinh:
            # Trên iPhone 6s (A9/Metal), sau khi dính BIF0 page fault, màn hình game & CAMetalLayer bị ĐÓNG BĂNG VĨNH VIỄN
            # ngay cả khi luồng CPU/C# vẫn ghi rol_heartbeat bình thường (hb_diff=0..5s)!
            # Do đó PHẢI restart sạch ngay khi có gpuEvent mới (vẫn được bảo vệ bởi ngưỡng tối đa 2 lần/giờ bên dưới).
            GPU_FAULT_STALLED=0
            LATEST_GPU_IPS=$(ls -t /var/mobile/Library/Logs/CrashReporter/gpuEvent-RealmofLegends-*.ips 2>/dev/null | head -n 1)
            if [ -n "$LATEST_GPU_IPS" ] && [ "$LATEST_GPU_IPS" != "$LAST_HANDLED_GPU_IPS" ]; then
                GPU_MTIME=$(get_file_mtime "$LATEST_GPU_IPS")
                LAST_HANDLED_GPU_IPS="$LATEST_GPU_IPS"
                if [ "$GPU_MTIME" -gt 0 ] && [ $((NOW - GPU_MTIME)) -le 180 ]; then
                    GPU_FAULT_STALLED=1
                fi
            fi

            if [ "$HB_DIFF" -gt 60 ] || [ "$GPU_FAULT_STALLED" -eq 1 ]; then
                # Giới hạn tần suất restart do treo: tối đa 2 lần / 60 phút để không spam login/logout gây hại tài khoản!
                if [ "$FREEZE_RESTART_WIN_START" -eq 0 ] || [ $((NOW - FREEZE_RESTART_WIN_START)) -ge 3600 ]; then
                    FREEZE_RESTART_WIN_START=$NOW
                    FREEZE_RESTART_COUNT=1
                else
                    FREEZE_RESTART_COUNT=$((FREEZE_RESTART_COUNT + 1))
                fi

                if [ "$GPU_FAULT_STALLED" -eq 1 ]; then
                    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🚨 Phát hiện Metal GPU BIF0 Fault treo cứng màn hình ($(basename "$LATEST_GPU_IPS"), hb_diff=${HB_DIFF}s, lần ${FREEZE_RESTART_COUNT}/4 trong 1h) -> Khởi động lại game sạch!" >> "$LOG_FILE"
                else
                    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] ⚠️ Heartbeat bị đơ hoàn toàn ${HB_DIFF}s (> 60s, lần ${FREEZE_RESTART_COUNT}/4 trong 1h)!" >> "$LOG_FILE"
                fi

                if [ "$FREEZE_RESTART_COUNT" -ge 5 ]; then
                    FREEZE_RESTART_COUNT=0
                    FREEZE_RESTART_WIN_START=$NOW
                    echo "[$(date '+%Y-%m-%d %H:%M:%S')] [ROL Watchdog] 🛡️ Đã treo lặp >= 5 lần trong 1 giờ -> Nghỉ an toàn 10 phút để bảo vệ tài khoản & làm mát GPU!" >> "$LOG_FILE"
                    run_cooldown_sleep 600 "frequent_freeze" 5
                    continue
                fi

                killall -9 RealmofLegends 2>/dev/null
                clear_game_session_signals
                prune_old_crash_logs
                sleep 25
                /var/jb/usr/bin/rol_sysproxy --clear-ram >/dev/null 2>&1 || true
                uiopen --bundleid "$APP_BUNDLE"
                LOGIN_START_TIME=$(date +%s)
                sleep 20
                continue
            fi
        fi
    fi
    sleep 5
done
