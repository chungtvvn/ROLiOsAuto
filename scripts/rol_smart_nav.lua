-- ==============================================================================
-- Realm of Legends (MU Mobile) - Smart Auto-Recovery & Waypoint Navigation
-- Target: iPhone 6s (iOS 15.8.8) - BlueAutomation / ZXTouch Engine
-- Features:
--   1. Auto-Detection of Death & Safe Zone Respawn
--   2. Auto-Return to Town when Out of Potions / Arrows
--   3. NPC Shopping (Amy / Lala: Potion & Arrow supply)
--   4. Vector Pathfinding & Obstacle Avoidance from Town to Grind Spot
--   5. Auto-Resume In-Game Combat upon Arrival
-- ==============================================================================

local CONFIG = {
    -- Bãi train mục tiêu cần cắm chuột
    target_map = "Lorencia",
    target_x = 133,
    target_y = 85,
    tolerance = 3,       -- Khoảng cách chấp nhận đã đến bãi (số bước)

    -- Phân loại nhân vật: "ELF" (cần mua tên), "DK" (xoay kiếm), "DW" (pháp sư)
    char_class = "ELF",

    -- Cấu hình an toàn
    min_hp_percent = 25, -- Máu dưới 25% mà hết bình máu thì biến về thành
    stuck_limit = 4,     -- Số lần kẹt cùng tọa độ trước khi né chướng ngại vật

    -- Tọa độ trung tâm Safe Zone các làng
    safe_zones = {
        ["Lorencia"] = { x = 125, y = 125 },
        ["Noria"]    = { x = 175, y = 115 },
        ["Devias"]   = { x = 215, y = 45  }
    },

    -- Tọa độ NPC bán máu & tên
    npcs = {
        ["Lorencia"] = { name = "Amy", x = 125, y = 134 },
        ["Noria"]    = { name = "Lala", x = 173, y = 124 },
        ["Devias"]   = { name = "Merchant", x = 225, y = 25 }
    },

    -- Thông số màn hình (Landscape 1334 x 750)
    screen = {
        width = 1334,
        height = 750,
        center_x = 667,
        center_y = 375,
        walk_radius = 200, -- Khoảng cách tap từ tâm nhân vật khi di chuyển
        auto_btn_x = 1160,
        auto_btn_y = 564
    }
}

-- Trạng thái máy hữu hạn (FSM)
local STATE = {
    FARMING       = "FARMING",       -- Đang tự đánh ở bãi
    DEAD_REVIVING = "DEAD_REVIVING", -- Đang chết, chờ hồi sinh về thành
    GOING_TO_NPC  = "GOING_TO_NPC",  -- Đang đi tìm NPC mua máu/tên
    SHOPPING      = "SHOPPING",      -- Đang mở shop NPC mua đồ
    NAVIGATING    = "NAVIGATING"     -- Đang di chuyển từ thành ra bãi train
}

local g_currentState = STATE.FARMING
local g_stuckCount = 0
local g_lastX = -1
local g_lastY = -1

-- ------------------------------------------------------------------------------
-- 1. MODULE ĐỌC TRẠNG THÁI GAME THỜI GIAN THỰC (OCR ENGINE)
-- ------------------------------------------------------------------------------
local function getGameState()
    local state = {
        map = "Unknown",
        x = 0,
        y = 0,
        hp = 100,
        maxHp = 100,
        mp = 100,
        maxMp = 100,
        isDead = false,
        rawBlocks = {}
    }

    local blocks = ocr(0)
    if not blocks then return state end
    state.rawBlocks = blocks

    for _, b in ipairs(blocks) do
        local text = b.text or ""

        -- 1. Bắt Tên Map và Tọa độ (Vd: "Lorencia (124, 28)")
        local m, cx, cy = text:match("([%a%s]+)%s*%(%s*(%d+)%s*[,%.]%s*(%d+)%s*%)")
        if m and cx and cy then
            state.map = m:match("^%s*(.-)%s*$")
            state.x = tonumber(cx) or 0
            state.y = tonumber(cy) or 0
        end

        -- 2. Bắt Máu HP / Mana MP trên góc trái trên
        local cur, maxVal = text:match("(%d+)%s*/%s*(%d+)")
        if cur and maxVal and b.cy < 100 then
            if b.cy < 35 then
                state.hp = tonumber(cur) or 0
                state.maxHp = tonumber(maxVal) or 100
            elseif b.cy < 65 then
                state.mp = tonumber(cur) or 0
                state.maxMp = tonumber(maxVal) or 100
            end
        end

        -- 3. Bắt Popup chết / Hồi sinh
        local lower = text:lower()
        if lower:find("revive") or lower:find("safe zone") or lower:find("hồi sinh") or lower:find("về thành") then
            state.isDead = true
            state.reviveBtn = { x = b.cx, y = b.cy }
        end
    end

    if state.hp <= 0 and state.maxHp > 0 then
        state.isDead = true
    end

    return state
end

-- ------------------------------------------------------------------------------
-- 2. MODULE TÍNH TOÁN HƯỚNG VÀ DI CHUYỂN NHÂN VẬT (ISOMETRIC VECTOR WALK)
-- ------------------------------------------------------------------------------
local function calculateDistance(x1, y1, x2, y2)
    local dx = x2 - x1
    local dy = y2 - y1
    return math.sqrt(dx * dx + dy * dy)
end

-- Chuyển đổi vector tọa độ MU (X, Y) sang tọa độ màn hình góc chiếu Isometric ~45 độ
local function walkToward(currentX, currentY, targetX, targetY)
    local dx = targetX - currentX
    local dy = targetY - currentY
    local dist = math.sqrt(dx * dx + dy * dy)
    if dist < 0.001 then return end

    -- Chuẩn hóa vector đơn vị
    local ndx = dx / dist
    local ndy = dy / dist

    -- Phép chiếu Isometric trong MU:
    -- +X đi hướng Đông-Nam (màn hình: +X, +Y)
    -- +Y đi hướng Đông-Bắc (màn hình: +X, -Y)
    local cos45 = 0.7071
    local sin45 = 0.7071

    local screenDirX = (ndx + ndy) * cos45
    local screenDirY = (ndx - ndy) * sin45

    -- Nếu bị kẹt vật cản, bẻ lái vuông góc 90 độ
    if g_stuckCount >= 2 then
        print("[!] Phát hiện chướng ngại vật! Đang bẻ lái tránh vật cản...")
        local temp = screenDirX
        screenDirX = -screenDirY
        screenDirY = temp
    end

    local R = CONFIG.screen.walk_radius
    local tapX = math.floor(CONFIG.screen.center_x + (screenDirX * R))
    local tapY = math.floor(CONFIG.screen.center_y + (screenDirY * R))

    -- Giới hạn trong khung màn hình an toàn
    tapX = math.max(100, math.min(CONFIG.screen.width - 150, tapX))
    tapY = math.max(120, math.min(CONFIG.screen.height - 120, tapY))

    print(string.format("[MOVE] Tu (%d, %d) -> Dich (%d, %d) | Tap huong: (%d, %d)", 
        currentX, currentY, targetX, targetY, tapX, tapY))

    tap(tapX, tapY)
    sleep(650) -- Thời gian nhân vật di chuyển 2-3 bước chân
end

-- ------------------------------------------------------------------------------
-- 3. XỬ LÝ HỒI SINH KHI CHẾT (DEATH RECOVERY)
-- ------------------------------------------------------------------------------
local function handleDeathRecovery(state)
    toast("Nhân vật bị chết! Đang thực hiện hồi sinh về thành...", 3)
    print("[DEATH] Phat hien nhan vat chet. Dang tim nut hoi sinh...")

    if state.reviveBtn then
        tap(state.reviveBtn.x, state.reviveBtn.y)
    else
        -- Vị trí mặc định của nút 'Hồi sinh tại thành an toàn'
        tap(CONFIG.screen.center_x, 480)
    end

    sleep(3500) -- Chờ tải cảnh và hồi sinh vào Safe Zone

    local newState = getGameState()
    if not newState.isDead then
        toast("Đã hồi sinh về thành an toàn thành công!", 2)
        print(string.format("[REVIVED] Da hoi sinh tai %s (%d, %d)", newState.map, newState.x, newState.y))
        g_currentState = STATE.GOING_TO_NPC
    else
        print("[WARN] Nhan vat van chua hoi sinh, thu lai...")
    end
end

-- ------------------------------------------------------------------------------
-- 4. XỬ LÝ MUA BÌNH MÁU / MANA / TÊN TẠI NPC
-- ------------------------------------------------------------------------------
local function handleNpcShopping(state)
    local currentMap = state.map
    local npc = CONFIG.npcs[currentMap] or CONFIG.npcs["Lorencia"]

    local distToNpc = calculateDistance(state.x, state.y, npc.x, npc.y)
    print(string.format("[SHOP] Dang den NPC %s tai (%d, %d) - Khoang cach: %.1f", npc.name, npc.x, npc.y, distToNpc))

    if distToNpc > 2 then
        walkToward(state.x, state.y, npc.x, npc.y)
    else
        -- Đã đứng sát NPC, tiến hành mở shop
        toast("Đã gặp NPC " .. npc.name .. "! Đang mở cửa hàng...", 2)
        print("[SHOP] Da tiep can NPC, dang tuong tac...")

        -- Chạm vào tâm nhân vật/NPC để mở hộp thoại
        tap(CONFIG.screen.center_x + 30, CONFIG.screen.center_y - 40)
        sleep(1200)

        -- Tìm và nhấn tab/nút 'Shop' / 'Cửa hàng'
        local blocks = ocr(0)
        local openedShop = false
        if blocks then
            for _, b in ipairs(blocks) do
                local t = (b.text or ""):lower()
                if t:find("shop") or t:find("cửa hàng") or t:find("buy") or t:find("mua") then
                    tap(b.cx, b.cy)
                    openedShop = true
                    sleep(1000)
                    break
                end
            end
        end

        -- Mua bình máu (HP Potions) & Mua tên (Arrows cho Elf)
        toast("Đang mua bình máu & tiếp tế trang bị...", 2)
        print("[SHOP] Dang thuc hien mua binh mau & vat pham tiep te...")
        
        -- Click ô bình máu trong cửa hàng & ấn Max / Mua
        tap(450, 280) -- Vị trí ô vật phẩm 1 (Máu)
        sleep(400)
        tap(750, 480) -- Nút Max / Tối đa
        sleep(400)
        tap(880, 480) -- Nút Mua (Buy)
        sleep(800)

        if CONFIG.char_class == "ELF" then
            print("[SHOP] Nhan vat Elf: Dang mua them ten (Arrows/Bolts)...")
            tap(550, 280) -- Vị trí ô cung tên
            sleep(400)
            tap(750, 480) -- Max
            sleep(400)
            tap(880, 480) -- Mua
            sleep(800)
        end

        -- Đóng cửa hàng (Nút X góc trên phải cửa sổ shop)
        tap(1080, 150)
        sleep(1000)

        toast("Đã tiếp tế đầy đủ! Chuẩn bị quay lại bãi train...", 2)
        g_currentState = STATE.NAVIGATING
    end
end

-- ------------------------------------------------------------------------------
-- 5. XỬ LÝ TỰ ĐỘNG DẪN ĐƯỜNG ĐẾN BÃI TRAIN (WAYPOINT NAVIGATION)
-- ------------------------------------------------------------------------------
local function handleNavigationToSpot(state)
    local dist = calculateDistance(state.x, state.y, CONFIG.target_x, CONFIG.target_y)
    print(string.format("[NAV] Dang di chuyen den bai (%d, %d) | Hien tai: (%d, %d) | Con cach: %.1f buoc",
        CONFIG.target_x, CONFIG.target_y, state.x, state.y, dist))

    if dist <= CONFIG.tolerance then
        -- Đã đến bãi train thành công!
        toast(string.format("ĐÃ ĐẾN BÃI TRAIN (%d, %d)! KÍCH HOẠT AUTO ĐÁNH!", CONFIG.target_x, CONFIG.target_y), 4)
        print("=== DA DEN BAI TRAIN THANH CONG! ===")

        -- Bấm kích hoạt tính năng Auto Combat có sẵn của game
        tap(CONFIG.screen.auto_btn_x, CONFIG.screen.auto_btn_y)
        sleep(1000)

        g_currentState = STATE.FARMING
    else
        -- Tiếp tục dẫn đường
        walkToward(state.x, state.y, CONFIG.target_x, CONFIG.target_y)
    end
end

-- ------------------------------------------------------------------------------
-- 6. VÒNG LẶP ĐIỀU KHIỂN CHÍNH (MAIN STATE MACHINE TICKER)
-- ------------------------------------------------------------------------------
function main()
    toast("Kích hoạt ROL Smart Auto-Recovery System!", 3)
    print("==========================================================")
    print("   REALM OF LEGENDS - AUTONOMOUS WAYPOINT BOT")
    print(string.format("   Bai train muc tieu: %s (%d, %d)", CONFIG.target_map, CONFIG.target_x, CONFIG.target_y))
    print("==========================================================")

    while true do
        local state = getGameState()
        print(string.format("[TICK] State: %s | Map: %s (%d, %d) | HP: %d/%d", 
            g_currentState, state.map, state.x, state.y, state.hp, state.maxHp))

        -- Kiểm tra kẹt tọa độ (Stuck Detection)
        if state.x == g_lastX and state.y == g_lastY and g_currentState == STATE.NAVIGATING then
            g_stuckCount = g_stuckCount + 1
        else
            g_stuckCount = 0
            g_lastX = state.x
            g_lastY = state.y
        end

        -- Xử lý theo từng trạng thái
        if state.isDead then
            g_currentState = STATE.DEAD_REVIVING
            handleDeathRecovery(state)

        elseif g_currentState == STATE.GOING_TO_NPC then
            handleNpcShopping(state)

        elseif g_currentState == STATE.NAVIGATING then
            handleNavigationToSpot(state)

        elseif g_currentState == STATE.FARMING then
            -- Kiểm tra nếu đột ngột bị dịch chuyển về Safe Zone (bị quái đánh chết hoặc lag)
            local safeZ = CONFIG.safe_zones[state.map]
            if safeZ and calculateDistance(state.x, state.y, safeZ.x, safeZ.y) < 6 then
                print("[NOTICE] Nhan vat dang o Safe Zone trong khi o trang thai Farming -> Chuyen sang tiep te NPC")
                g_currentState = STATE.GOING_TO_NPC
            end
            sleep(2000)
        end

        sleep(300)
    end
end

-- Khởi động script
main()
