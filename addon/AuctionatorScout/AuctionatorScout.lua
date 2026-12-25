-- Auctionator Scout
-- Records what the Auctionator price database does not contain, so the
-- Auctionator Scout web app can analyse crafting and flipping:
--   * every recipe your characters know (open each profession window once)
--   * vendor buy prices of reagents (open merchants)
--   * name / quality / vendor sell price of every item in Auctionator's database
--   * every auction on the AH after a full list download (/scout scan), and
--     which auctions sold between two downloads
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

-- Auctionator's data for the current realm. Realmless clients (WoW Forever)
-- return an empty realm name, so if our guess at Auctionator's key misses, use
-- the realm Auctionator has loaded: the active realm is the only one stored as
-- a table (inactive realms are serialized strings).
local function AuctionatorRealmData()
  local pdb = AUCTIONATOR_PRICE_DATABASE
  if type(pdb) ~= "table" then return nil end
  local key = AuctionatorRealmKey()
  if type(pdb[key]) == "table" then return pdb[key], key end
  local faction = UnitFactionGroup("player") or ""
  local fallback, fallbackKey
  for k, v in pairs(pdb) do
    if k ~= "__dbversion" and type(v) == "table" then
      if faction ~= "" and tostring(k):sub(-#faction) == faction then return v, k end
      fallback, fallbackKey = fallback or v, fallbackKey or k
    end
  end
  return fallback, fallbackKey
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
  local realmData, realmKey = AuctionatorRealmData()
  if type(realmData) ~= "table" then
    if announce then Print("no Auctionator data for this realm yet. Do a full scan first.") end
    return 0
  end
  if CHAR then CHAR.auctionatorRealm = realmKey end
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
-- Recipes: legacy TradeSkill API (original client, most professions)
---------------------------------------------------------------------------
local function ScanLegacyTradeSkill()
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
-- Recipes: C_TradeSkillUI (newer clients, e.g. WoW Forever; all professions
-- including Enchanting). Written against both the older per-reagent
-- functions and the newer GetRecipeSchematic, whichever the client has.
---------------------------------------------------------------------------
local RELATIVE_DIFFICULTY = { [0] = "optimal", [1] = "medium", [2] = "easy", [3] = "trivial" }

local function TradeSkillLine()
  local T = C_TradeSkillUI
  if T.GetBaseProfessionInfo then
    local ok, info = pcall(T.GetBaseProfessionInfo)
    if ok and type(info) == "table" and info.professionName and info.professionName ~= "" then
      return info.professionName, info.skillLevel, info.maxSkillLevel
    end
  end
  if T.GetTradeSkillLine then
    local ok, _, name, rank, maxRank = pcall(T.GetTradeSkillLine)
    if ok and name and name ~= "" then return name, rank, maxRank end
  end
end

local function BasicReagentSlot(slot)
  local types = Enum and Enum.CraftingReagentType
  if slot.reagentType == nil or not types or types.Basic == nil then return true end
  return slot.reagentType == types.Basic
end

local function ModernRecipe(recipeID, info)
  local T = C_TradeSkillUI
  local recipe = {
    name = info.name, spell = recipeID, min = 1, max = 1, reagents = {},
    d = info.difficulty or RELATIVE_DIFFICULTY[info.relativeDifficulty],
  }
  local missing = 0
  local schematic
  if T.GetRecipeSchematic then
    local ok, res = pcall(T.GetRecipeSchematic, recipeID, false)
    if ok and type(res) == "table" then schematic = res end
  end

  if schematic then
    recipe.out = schematic.outputItemID
    recipe.min = schematic.quantityMin or 1
    recipe.max = schematic.quantityMax or recipe.min
    for _, slot in ipairs(schematic.reagentSlotSchematics or {}) do
      if BasicReagentSlot(slot) then
        local first = slot.reagents and slot.reagents[1]
        local id = first and first.itemID
        if not id then missing = missing + 1 end
        table.insert(recipe.reagents, { id = id, n = slot.quantityRequired or 1, name = id and GetItemInfoCompat(id) or nil })
        QueueItem(id)
      end
    end
  else
    if T.GetRecipeItemLink then recipe.out = IDFromLink(T.GetRecipeItemLink(recipeID)) end
    if T.GetRecipeNumItemsProduced then
      local minMade, maxMade = T.GetRecipeNumItemsProduced(recipeID)
      recipe.min, recipe.max = minMade or 1, maxMade or minMade or 1
    end
    for r = 1, (T.GetRecipeNumReagents and T.GetRecipeNumReagents(recipeID) or 0) do
      local rName, _, count = T.GetRecipeReagentInfo(recipeID, r)
      local id = IDFromLink(T.GetRecipeReagentItemLink and T.GetRecipeReagentItemLink(recipeID, r))
      if not id then missing = missing + 1 end
      table.insert(recipe.reagents, { id = id, n = count, name = rName })
      QueueItem(id)
    end
  end
  QueueItem(recipe.out)
  return recipe, missing
end

local function ScanModernTradeSkill()
  local T = C_TradeSkillUI
  if not T.GetAllRecipeIDs or not T.GetRecipeInfo then return end
  for _, check in ipairs({ "IsTradeSkillLinked", "IsTradeSkillGuild", "IsNPCCrafting" }) do
    if T[check] and T[check]() then return end
  end
  local profName, rank, maxRank = TradeSkillLine()
  if not profName then return end

  local recipes, missing, failed = {}, 0, 0
  for _, recipeID in ipairs(T.GetAllRecipeIDs() or {}) do
    local info = T.GetRecipeInfo(recipeID)
    if type(info) == "table" and info.learned ~= false and info.name then
      local ok, recipe, miss = pcall(ModernRecipe, recipeID, info)
      if ok then
        table.insert(recipes, recipe)
        missing = missing + miss
      else
        failed = failed + 1
      end
    end
  end
  if #recipes == 0 then return end -- list not loaded yet; the next update event rescans

  CHAR.professions[profName] = { rank = rank, max = maxRank, scanned = time(), recipes = recipes, api = "C_TradeSkillUI" }
  return profName, #recipes, missing + failed
end

local function ScanTradeSkill()
  if GetTradeSkillLine and GetNumTradeSkills then return ScanLegacyTradeSkill() end
  if C_TradeSkillUI then return ScanModernTradeSkill() end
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
-- Auction listings and sales
--
-- Auctionator's database keeps only the cheapest price and the quantity per
-- day. When the client downloads the full auction list (a "replicate" scan:
-- /scout scan, or Auctionator's full scan in replicate mode), we save every
-- auction: item, stack size, buyout, seller and time left. Comparing two scans
-- shows which auctions disappeared before they could have expired: those were
-- bought (or cancelled; a seller who relists the item counts as cancelled).
--
-- Saved per Auctionator realm key in DB.market[key]:
--   listings = { scanned, count, owners = {names}, items = { [itemID] = "count,buyout,owner,band;..." } }
--              owner is an index into owners (0 = unknown), band = time-left band (9 = unknown)
--   sales    = { { t, dt, items = { [itemID] = "sold,units,value,cancelled,ended" } }, ... }
--              per pair of scans dt seconds apart; "ended" = gone but could have expired
---------------------------------------------------------------------------
-- Shortest time an auction can still have left in each Enum.AuctionHouseTimeLeftBand
-- (0 = under 30 min, 1 = 30 min-2 h, 2 = 2-12 h, 3 = 12-48 h).
local BAND_MIN_SECONDS = { [0] = 0, [1] = 30 * 60, [2] = 2 * 3600, [3] = 12 * 3600 }
local SALES_KEEP_DAYS, SALES_KEEP_MAX = 30, 200
-- A vanished auction priced above this multiple of the item's usual unit price
-- almost certainly expired or was cancelled, it was not bought.
local OUTLIER_FACTOR = 3

-- Median unit price over all auctions of both scans, each auction counted once
-- (so one big overpriced stack can't become the "usual" price)
local function MedianUnitPrice(lists)
  local prices = {}
  for _, list in ipairs(lists) do
    for _, a in ipairs(list) do
      if a.buyout > 0 and a.count > 0 then prices[#prices + 1] = a.buyout / a.count end
    end
  end
  if #prices == 0 then return nil end
  table.sort(prices)
  return prices[math.floor((#prices + 1) / 2)]
end

local READ_BATCH = 4000

local listingFrame = CreateFrame("Frame")
local listingRead            -- the scan being read, if any
local ahOpen = false
local replicateRequestedAt   -- GetTime() of the last ReplicateItems call (ours or another addon's)
local replicateHandledFor    -- the request we already read
local lastReplicateRead = -math.huge
local replicatePending = false

local function MarketDB()
  local _, key = AuctionatorRealmData()
  key = key or AuctionatorRealmKey()
  DB.market = DB.market or {}
  DB.market[key] = DB.market[key] or {}
  local market = DB.market[key]
  market.sales = market.sales or {}
  return market, key
end

local function ParseListings(snapshot, id)
  local list = {}
  local str = snapshot.items[id]
  if not str then return list end
  for count, buyout, owner, band in str:gmatch("(%d+),(%d+),(%d+),(%d+)") do
    list[#list + 1] = {
      count = tonumber(count), buyout = tonumber(buyout),
      owner = snapshot.owners[tonumber(owner)], band = tonumber(band),
    }
  end
  return list
end

-- Compare two listing snapshots; returns one sales record (or nil if the scans
-- are too far apart to say anything).
local function CompareSnapshots(prev, cur)
  local dt = (cur.scanned or 0) - (prev.scanned or 0)
  if dt <= 0 or dt > 48 * 3600 then return nil end
  local record = { t = cur.scanned, dt = dt, items = {} }

  for id in pairs(prev.items) do
    -- Group identical auctions (same stack size and buyout) from both scans
    local buckets = {}
    local function bucket(a)
      local key = a.count .. ":" .. a.buyout
      local b = buckets[key]
      if not b then b = { before = {}, after = {} }; buckets[key] = b end
      return b
    end
    local before, after = ParseListings(prev, id), ParseListings(cur, id)
    for _, a in ipairs(before) do table.insert(bucket(a).before, a) end
    for _, a in ipairs(after) do table.insert(bucket(a).after, a) end
    local usual = MedianUnitPrice({ before, after })

    -- Match auctions still listed: same seller first, then any (seller unknown)
    local gone, newByOwner = {}, {}
    for _, b in pairs(buckets) do
      local after = b.after
      local used = {}
      local unmatched = {}
      for _, a in ipairs(b.before) do
        local hit
        for j, x in ipairs(after) do
          if not used[j] and a.owner and x.owner == a.owner then hit = j; break end
        end
        if hit then used[hit] = true else unmatched[#unmatched + 1] = a end
      end
      for _, a in ipairs(unmatched) do
        local hit
        for j, x in ipairs(after) do
          if not used[j] and (not a.owner or not x.owner) then hit = j; break end
        end
        if hit then used[hit] = true else gone[#gone + 1] = a end
      end
      for j, x in ipairs(after) do
        if not used[j] and x.owner then newByOwner[x.owner] = (newByOwner[x.owner] or 0) + 1 end
      end
    end

    local sold, units, value, cancelled, ended = 0, 0, 0, 0, 0
    for _, a in ipairs(gone) do
      if a.buyout > 0 then
        local minLeft = BAND_MIN_SECONDS[a.band]
        if not minLeft or dt >= minLeft then
          ended = ended + 1
        elseif usual and a.buyout / a.count > usual * OUTLIER_FACTOR then
          ended = ended + 1 -- far overpriced: expired or cancelled, not bought
        elseif a.owner and (newByOwner[a.owner] or 0) > 0 then
          newByOwner[a.owner] = newByOwner[a.owner] - 1
          cancelled = cancelled + 1
        else
          sold, units, value = sold + 1, units + a.count, value + a.buyout
        end
      end
    end
    if sold + cancelled + ended > 0 then
      record.items[id] = ("%d,%d,%d,%d,%d"):format(sold, units, value, cancelled, ended)
    end
  end
  return record
end

local function PruneSales(sales, now)
  local keep = {}
  for _, r in ipairs(sales) do
    if now - (r.t or 0) <= SALES_KEEP_DAYS * 86400 then keep[#keep + 1] = r end
  end
  while #keep > SALES_KEEP_MAX do table.remove(keep, 1) end
  return keep
end

local function ReadReplicateIndex(s, i)
  local _, _, count, _, _, _, _, _, _, buyout, _, _, _, owner, ownerFull, _, itemID = C_AuctionHouse.GetReplicateItemInfo(i)
  if not itemID then return end
  local band = C_AuctionHouse.GetReplicateItemTimeLeft and C_AuctionHouse.GetReplicateItemTimeLeft(i)
  local entry = { count or 1, buyout or 0, 0, band or 9 }
  local who = ownerFull or owner
  if who and who ~= "" then
    local oi = s.ownerIndex[who]
    if not oi then
      s.owners[#s.owners + 1] = who
      oi = #s.owners
      s.ownerIndex[who] = oi
    end
    entry[3] = oi
  else
    s.missingOwner[#s.missingOwner + 1] = { i, entry }
  end
  local list = s.perItem[itemID]
  if not list then list = {}; s.perItem[itemID] = list end
  list[#list + 1] = entry
  s.count = s.count + 1
end

local function FinishListingRead()
  local s = listingRead
  listingRead = nil
  if not s then return end
  -- Seller names that weren't cached yet usually arrive within seconds
  local stillMissing = 0
  if C_AuctionHouse.GetNumReplicateItems() == s.n then
    for _, m in ipairs(s.missingOwner) do
      local who = select(15, C_AuctionHouse.GetReplicateItemInfo(m[1])) or select(14, C_AuctionHouse.GetReplicateItemInfo(m[1]))
      if who and who ~= "" then
        local oi = s.ownerIndex[who]
        if not oi then
          s.owners[#s.owners + 1] = who
          oi = #s.owners
          s.ownerIndex[who] = oi
        end
        m[2][3] = oi
      else
        stillMissing = stillMissing + 1
      end
    end
  end

  local snapshot = { scanned = s.started, count = s.count, owners = s.owners, items = {} }
  for id, list in pairs(s.perItem) do
    local parts = {}
    for k, e in ipairs(list) do parts[k] = e[1] .. "," .. e[2] .. "," .. e[3] .. "," .. e[4] end
    snapshot.items[id] = table.concat(parts, ";")
  end

  local market = MarketDB()
  local record = market.listings and CompareSnapshots(market.listings, snapshot)
  if record then table.insert(market.sales, record) end
  market.sales = PruneSales(market.sales, s.started)
  market.listings = snapshot

  local msg = ("saved %d auctions from %d sellers"):format(s.count, #s.owners)
  if record then
    local sold = 0
    for _, v in pairs(record.items) do sold = sold + tonumber(v:match("^(%d+)")) end
    msg = msg .. (". %d auctions sold since the previous list (%s ago)"):format(sold, SecondsToTime and SecondsToTime(record.dt) or (math.floor(record.dt / 60) .. " min"))
  elseif market.sales and #market.sales == 0 then
    msg = msg .. ". Scan again later (within 12 hours) to see what sold in between"
  end
  if stillMissing > 0 then msg = msg .. (" (%d without seller name)"):format(stillMissing) end
  Print(msg .. ". /reload to save.")
end

local function ReadListingBatch()
  local s = listingRead
  if not s then listingFrame:SetScript("OnUpdate", nil); return end
  if C_AuctionHouse.GetNumReplicateItems() ~= s.n then
    listingFrame:SetScript("OnUpdate", nil)
    listingRead = nil
    Print("the auction list changed or the auction house closed while reading it. Try /scout scan again.")
    return
  end
  local last = math.min(s.index + READ_BATCH - 1, s.n) -- reads 0..n: covers 0- and 1-based indexes
  for i = s.index, last do ReadReplicateIndex(s, i) end
  s.index = last + 1
  if s.index > s.n then
    listingFrame:SetScript("OnUpdate", nil)
    C_Timer.After(#s.missingOwner > 0 and 4 or 0, FinishListingRead)
  end
end

local function StartListingRead()
  if listingRead then return end
  local n = C_AuctionHouse.GetNumReplicateItems and C_AuctionHouse.GetNumReplicateItems() or 0
  if n == 0 then return end
  listingRead = {
    n = n, index = 0, started = time(), count = 0,
    owners = {}, ownerIndex = {}, perItem = {}, missingOwner = {},
  }
  listingFrame:SetScript("OnUpdate", ReadListingBatch)
end

local function OnReplicateList()
  if listingRead or replicatePending then return end
  if replicateRequestedAt then
    if replicateHandledFor == replicateRequestedAt then return end
  elseif GetTime() - lastReplicateRead < 300 then
    return
  end
  -- The event can fire more than once while the list arrives: wait for it to settle
  replicatePending = true
  C_Timer.After(2, function()
    replicatePending = false
    replicateHandledFor = replicateRequestedAt
    lastReplicateRead = GetTime()
    StartListingRead()
  end)
end

if C_AuctionHouse and C_AuctionHouse.ReplicateItems and hooksecurefunc then
  hooksecurefunc(C_AuctionHouse, "ReplicateItems", function() replicateRequestedAt = GetTime() end)
end

local function RequestListingScan()
  if not (C_AuctionHouse and C_AuctionHouse.ReplicateItems) then
    Print("this client can't download the full auction list.")
    return
  end
  if not ahOpen then
    Print("open the auction house first.")
    return
  end
  if listingRead then
    Print("still reading the last auction list.")
    return
  end
  C_AuctionHouse.ReplicateItems()
  Print("downloading the full auction list... (the game allows this once every 15 minutes)")
  local requested = replicateRequestedAt
  C_Timer.After(60, function()
    if replicateRequestedAt == requested and replicateHandledFor ~= requested and not listingRead then
      Print("no auction list arrived. The game allows one full download every 15 minutes, including Auctionator's. Try again later.")
    end
  end)
end

---------------------------------------------------------------------------
-- Events & slash command
---------------------------------------------------------------------------
local events = CreateFrame("Frame")
-- Clients differ in which events exist (e.g. CRAFT_* is original-game only).
-- Registering an unknown event throws an error, which would stop the whole
-- addon from loading, so register each one safely and remember the misses.
local unknownEvents = {}
for _, name in ipairs({
  "PLAYER_LOGIN", "TRADE_SKILL_SHOW", "TRADE_SKILL_UPDATE", "TRADE_SKILL_LIST_UPDATE",
  "TRADE_SKILL_DATA_SOURCE_CHANGED",
  "CRAFT_SHOW", "CRAFT_UPDATE", "MERCHANT_SHOW", "AUCTION_HOUSE_CLOSED",
  "GET_ITEM_INFO_RECEIVED", "SKILL_LINES_CHANGED", "AUCTION_HOUSE_SHOW", "REPLICATE_ITEM_LIST_UPDATE",
}) do
  if not pcall(events.RegisterEvent, events, name) then
    table.insert(unknownEvents, name)
  end
end

events:SetScript("OnEvent", function(_, event, arg1, arg2)
  if event == "PLAYER_LOGIN" then
    InitDB()
    -- Look up names for anything new in Auctionator's database (quietly)
    C_Timer.After(15, function() QueueAuctionatorItems(false) end)
  elseif not DB then
    return
  elseif event == "TRADE_SKILL_SHOW" or event == "TRADE_SKILL_UPDATE" or event == "TRADE_SKILL_LIST_UPDATE"
      or event == "TRADE_SKILL_DATA_SOURCE_CHANGED" then
    Debounced("trade", ScanTradeSkill)
  elseif event == "CRAFT_SHOW" or event == "CRAFT_UPDATE" then
    Debounced("craft", ScanCraft)
  elseif event == "MERCHANT_SHOW" then
    C_Timer.After(0.5, ScanMerchant)
  elseif event == "AUCTION_HOUSE_SHOW" then
    ahOpen = true
  elseif event == "REPLICATE_ITEM_LIST_UPDATE" then
    OnReplicateList()
  elseif event == "AUCTION_HOUSE_CLOSED" then
    ahOpen = false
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
  elseif msg == "scan" then
    RequestListingScan()
  elseif msg == "api" then
    local T = C_TradeSkillUI or {}
    local names = {}
    for _, n in ipairs({ "GetAllRecipeIDs", "GetRecipeInfo", "GetRecipeSchematic", "GetRecipeNumReagents",
        "GetRecipeReagentItemLink", "GetRecipeItemLink", "GetBaseProfessionInfo", "GetTradeSkillLine" }) do
      table.insert(names, n .. "=" .. (T[n] and "yes" or "no"))
    end
    Print("C_TradeSkillUI: " .. table.concat(names, ", "))
    Print("C_AuctionHouse ReplicateItems=" .. (C_AuctionHouse and C_AuctionHouse.ReplicateItems and "yes" or "no")
      .. ", GetReplicateItemTimeLeft=" .. (C_AuctionHouse and C_AuctionHouse.GetReplicateItemTimeLeft and "yes" or "no"))
    Print("legacy GetNumTradeSkills=" .. (GetNumTradeSkills and "yes" or "no") .. ", GetNumCrafts=" .. (GetNumCrafts and "yes" or "no"))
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
    local _, realmKey = AuctionatorRealmData()
    Print("Auctionator realm key: " .. (realmKey and ('"' .. realmKey .. '"') or "none yet (do a full scan)"))
    Print("professions: " .. (#profs > 0 and table.concat(profs, ", ") or "none yet. Open each profession window once."))
    Print(("%d items with info, %d vendor prices."):format(items, vendor))
    local market = DB.market and DB.market[select(2, AuctionatorRealmData()) or AuctionatorRealmKey()]
    if market and market.listings then
      Print(("auction list: %d auctions, saved %s ago; %d comparisons for sales."):format(market.listings.count or 0,
        SecondsToTime and SecondsToTime(time() - market.listings.scanned) or ((time() - market.listings.scanned) .. "s"), #(market.sales or {})))
    else
      Print("auction list: none yet. At the auction house type /scout scan.")
    end
    Print("Commands: /scout scan, /scout items, /scout api, /scout reset, /scout wipe")
    Print("Data is written to disk when you /reload or log out.")
    if #unknownEvents > 0 then
      Print("events not available in this client: " .. table.concat(unknownEvents, ", "))
    end
  end
end
