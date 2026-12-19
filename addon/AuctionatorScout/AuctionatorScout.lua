-- Auctionator Scout
-- Records what the Auctionator price database does not contain, so the
-- Auctionator Scout web app can analyse crafting and flipping:
--   * every recipe your characters know (open each profession window once)
--   * vendor buy prices of reagents (open merchants)
--   * name / quality / vendor sell price of every item in Auctionator's database
--
-- Data is written to WTF/Account/<ACCOUNT>/SavedVariables/AuctionatorScout.lua
-- when you log out or /reload.

local ADDON_NAME = ...
local PREFIX = "|cff33aaffAuctionator Scout|r: "

local GetItemInfoCompat = (C_Item and C_Item.GetItemInfo) or GetItemInfo
local RequestItem = (C_Item and C_Item.RequestLoadItemDataByID) or function() end

local DB, CHAR

local function Print(msg)
  DEFAULT_CHAT_FRAME:AddMessage(PREFIX .. msg)
end

local function IDFromLink(link)
  if type(link) ~= "string" then return nil end
  local id = link:match("item:(%d+)")
  return id and tonumber(id) or nil
end

local function AuctionatorRealmKey()
  return (GetRealmName() or "?") .. " " .. (UnitFactionGroup("player") or "")
end

local function InitDB()
  AuctionatorScoutDB = AuctionatorScoutDB or {}
  DB = AuctionatorScoutDB
  DB.version = 1
  DB.chars = DB.chars or {}
  DB.items = DB.items or {}
  DB.vendor = DB.vendor or {}

  local version, build, _, interface = GetBuildInfo()
  DB.client = { version = version, build = build, interface = interface }

  local key = (UnitName("player") or "?") .. "-" .. (GetRealmName() or "?")
  DB.chars[key] = DB.chars[key] or {}
  CHAR = DB.chars[key]
  CHAR.name = UnitName("player")
  CHAR.realm = GetRealmName()
  CHAR.faction = UnitFactionGroup("player")
  CHAR.auctionatorRealm = AuctionatorRealmKey()
  CHAR.level = UnitLevel("player")
  CHAR.professions = CHAR.professions or {}
end

---------------------------------------------------------------------------
-- Item info
---------------------------------------------------------------------------
local pending, pendingCount = {}, 0
local queue, queueIndex = {}, 1
local worker = CreateFrame("Frame")

local function RecordItem(id)
  local name, _, quality, ilvl, reqLevel, class, subclass, stack, equipLoc, _, sellPrice = GetItemInfoCompat(id)
  if name then
    DB.items[id] = {
      n = name, q = quality, il = ilvl, rl = reqLevel,
      c = class, sc = subclass, st = stack, eq = equipLoc, s = sellPrice,
    }
    if pending[id] then
      pending[id] = nil
      pendingCount = pendingCount - 1
    end
    return true
  end
  return false
end

local function Work()
  local budget = 40
  while budget > 0 and queueIndex <= #queue do
    local id = queue[queueIndex]
    queueIndex = queueIndex + 1
    budget = budget - 1
    if not RecordItem(id) then
      if not pending[id] then
        pending[id] = true
        pendingCount = pendingCount + 1
      end
      RequestItem(id)
    end
  end
  if queueIndex > #queue then
    worker:SetScript("OnUpdate", nil)
    queue, queueIndex = {}, 1
    if worker.announce then
      worker.announce = nil
      C_Timer.After(5, function()
        local known = 0
        for _ in pairs(DB.items) do known = known + 1 end
        Print(("item info: %d items known, %d still loading. /reload to save."):format(known, pendingCount))
      end)
    end
  end
end

local function QueueItem(id, force)
  if not id then return end
  if not force and DB.items[id] then return end
  table.insert(queue, id)
  if not worker:GetScript("OnUpdate") then
    worker:SetScript("OnUpdate", Work)
  end
end

-- Queue every item in Auctionator's price database for the current realm
local function QueueAuctionatorItems(announce)
  if type(AUCTIONATOR_PRICE_DATABASE) ~= "table" then
    if announce then Print("Auctionator's price database is not loaded.") end
    return 0
  end
  local realmData = AUCTIONATOR_PRICE_DATABASE[AuctionatorRealmKey()]
  if type(realmData) ~= "table" then
    if announce then Print("no Auctionator data for " .. AuctionatorRealmKey() .. " yet. Do a full scan first.") end
    return 0
  end
  local count = 0
  for key in pairs(realmData) do
    local id = tonumber(key) or tonumber(tostring(key):match("^gr?:(%d+)"))
    if id and not DB.items[id] then
      QueueItem(id)
      count = count + 1
    end
  end
  if announce then
    worker.announce = true
    Print(("looking up %d new items from Auctionator's database..."):format(count))
  end
  return count
end

---------------------------------------------------------------------------
-- Recipes: TradeSkill API (most professions)
---------------------------------------------------------------------------
local function ScanTradeSkill()
  if not GetTradeSkillLine or not GetNumTradeSkills then return end
  local profName, rank, maxRank = GetTradeSkillLine()
  if not profName or profName == "UNKNOWN" then return end
  if IsTradeSkillLinked and IsTradeSkillLinked() then return end

  pcall(ExpandTradeSkillSubClass, 0)

  local recipes, missing = {}, 0
  for i = 1, GetNumTradeSkills() do
    local name, kind = GetTradeSkillInfo(i)
    if name and kind ~= "header" and kind ~= "subheader" then
      local minMade, maxMade = 1, 1
      if GetTradeSkillNumMade then minMade, maxMade = GetTradeSkillNumMade(i) end
      local recipe = {
        name = name, d = kind,
        out = IDFromLink(GetTradeSkillItemLink(i)),
        min = minMade or 1, max = maxMade or minMade or 1,
        reagents = {},
      }
      if GetTradeSkillRecipeLink then
        local link = GetTradeSkillRecipeLink(i)
        recipe.spell = link and tonumber(link:match("enchant:(%d+)") or link:match("spell:(%d+)")) or nil
      end
      for r = 1, GetTradeSkillNumReagents(i) do
        local rName, _, count = GetTradeSkillReagentInfo(i, r)
        local id = IDFromLink(GetTradeSkillReagentItemLink(i, r))
        if not id then missing = missing + 1 end
        table.insert(recipe.reagents, { id = id, n = count, name = rName })
        QueueItem(id)
      end
      QueueItem(recipe.out)
      table.insert(recipes, recipe)
    end
  end

  CHAR.professions[profName] = { rank = rank, max = maxRank, scanned = time(), recipes = recipes }
  return profName, #recipes, missing
end

---------------------------------------------------------------------------
-- Recipes: Craft API (Enchanting in the original game)
---------------------------------------------------------------------------
local function ScanCraft()
  if not GetNumCrafts or not GetCraftDisplaySkillLine then return end
  local profName, rank, maxRank = GetCraftDisplaySkillLine()
  if not profName then return end -- Beast Training etc.

  local recipes, missing = {}, 0
  for i = 1, GetNumCrafts() do
    local name, _, kind = GetCraftInfo(i)
    if name and kind ~= "header" then
      local link = GetCraftItemLink and GetCraftItemLink(i)
      local recipe = {
        name = name, d = kind,
        out = IDFromLink(link),
        spell = link and tonumber(link:match("enchant:(%d+)") or link:match("spell:(%d+)")) or nil,
        min = 1, max = 1,
        reagents = {},
      }
      for r = 1, GetCraftNumReagents(i) do
        local rName, _, count = GetCraftReagentInfo(i, r)
        local id = IDFromLink(GetCraftReagentItemLink(i, r))
        if not id then missing = missing + 1 end
        table.insert(recipe.reagents, { id = id, n = count, name = rName })
        QueueItem(id)
      end
      QueueItem(recipe.out)
      table.insert(recipes, recipe)
    end
  end

  CHAR.professions[profName] = { rank = rank, max = maxRank, scanned = time(), recipes = recipes, craftApi = true }
  return profName, #recipes, missing
end

-- Debounce: profession windows fire many update events while loading
local scanTimers = {}
local function Debounced(key, fn)
  if scanTimers[key] then return end
  scanTimers[key] = true
  C_Timer.After(0.6, function()
    -- Scanning expands headers, which fires another update event: ignore
    -- events for a moment so we don't rescan in a loop.
    C_Timer.After(1.5, function() scanTimers[key] = nil end)
    local ok, profName, count, missing = pcall(fn)
    if not ok then
      Print("scan failed: " .. tostring(profName))
    elseif profName then
      local last = CHAR.lastReport and CHAR.lastReport[profName]
      if last ~= count then
        CHAR.lastReport = CHAR.lastReport or {}
        CHAR.lastReport[profName] = count
        Print(("saved %d %s recipes%s."):format(count, profName,
          missing > 0 and (" (" .. missing .. " reagents still loading, reopen the window)") or ""))
      end
    end
  end)
end

---------------------------------------------------------------------------
-- Vendor prices
---------------------------------------------------------------------------
local function ScanMerchant()
  local count = 0
  for i = 1, GetMerchantNumItems() do
    local price, stack, available, extendedCost
    if C_MerchantFrame and C_MerchantFrame.GetItemInfo then
      local info = C_MerchantFrame.GetItemInfo(i)
      if info then
        price, stack, available, extendedCost = info.price, info.stackCount, info.numAvailable, info.hasExtendedCost
      end
    else
      local _
      _, _, price, stack, available, _, _, extendedCost = GetMerchantItemInfo(i)
    end
    local id = (GetMerchantItemID and GetMerchantItemID(i)) or IDFromLink(GetMerchantItemLink(i))
    if id and price and price > 0 and (stack or 0) > 0 and available == -1 and not extendedCost then
      DB.vendor[id] = price / stack
      QueueItem(id)
      count = count + 1
    end
  end
  return count
end

---------------------------------------------------------------------------
-- Events & slash command
---------------------------------------------------------------------------
local events = CreateFrame("Frame")
events:RegisterEvent("PLAYER_LOGIN")
events:RegisterEvent("TRADE_SKILL_SHOW")
events:RegisterEvent("TRADE_SKILL_UPDATE")
events:RegisterEvent("CRAFT_SHOW")
events:RegisterEvent("CRAFT_UPDATE")
events:RegisterEvent("MERCHANT_SHOW")
events:RegisterEvent("AUCTION_HOUSE_CLOSED")
events:RegisterEvent("GET_ITEM_INFO_RECEIVED")
events:RegisterEvent("SKILL_LINES_CHANGED")

events:SetScript("OnEvent", function(_, event, arg1, arg2)
  if event == "PLAYER_LOGIN" then
    InitDB()
    -- Look up names for anything new in Auctionator's database (quietly)
    C_Timer.After(15, function() QueueAuctionatorItems(false) end)
  elseif not DB then
    return
  elseif event == "TRADE_SKILL_SHOW" or event == "TRADE_SKILL_UPDATE" then
    Debounced("trade", ScanTradeSkill)
  elseif event == "CRAFT_SHOW" or event == "CRAFT_UPDATE" then
    Debounced("craft", ScanCraft)
  elseif event == "MERCHANT_SHOW" then
    C_Timer.After(0.5, ScanMerchant)
  elseif event == "AUCTION_HOUSE_CLOSED" then
    -- A scan may have added new items
    C_Timer.After(2, function() QueueAuctionatorItems(false) end)
  elseif event == "GET_ITEM_INFO_RECEIVED" then
    if arg1 and pending[arg1] and arg2 ~= false then RecordItem(arg1) end
  elseif event == "SKILL_LINES_CHANGED" then
    CHAR.level = UnitLevel("player")
  end
end)

SLASH_AUCTIONATORSCOUT1 = "/scout"
SlashCmdList.AUCTIONATORSCOUT = function(msg)
  msg = (msg or ""):lower():match("^%s*(.-)%s*$")
  if not DB then InitDB() end
  if msg == "items" then
    QueueAuctionatorItems(true)
  elseif msg == "reset" then
    CHAR.professions = {}
    Print("cleared saved recipes for this character. Reopen your profession windows.")
  elseif msg == "wipe" then
    AuctionatorScoutDB = nil
    InitDB()
    Print("all Auctionator Scout data wiped.")
  else
    local profs, items, vendor = {}, 0, 0
    for name, p in pairs(CHAR.professions) do
      table.insert(profs, ("%s %d/%d (%d recipes)"):format(name, p.rank or 0, p.max or 0, #(p.recipes or {})))
    end
    for _ in pairs(DB.items) do items = items + 1 end
    for _ in pairs(DB.vendor) do vendor = vendor + 1 end
    Print("Auctionator realm key: " .. AuctionatorRealmKey())
    Print("professions: " .. (#profs > 0 and table.concat(profs, ", ") or "none yet. Open each profession window once."))
    Print(("%d items with info, %d vendor prices. Commands: /scout items, /scout reset, /scout wipe"):format(items, vendor))
    Print("Data is written to disk when you /reload or log out.")
  end
end
