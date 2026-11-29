-- Phone VR: riceve l'orientamento del telefono e tiene il giocatore a piedi, in prima persona.

local M = {}
M.dependencies = { 'ui_imgui' }
local logTag = 'phonevr'
local PORT = 9771

local state = {
  connected = false,
  yaw = 0,
  pitch = 0,
  roll = 0,
  calibrate = false,
  originYaw = 0,
  haveOrigin = false,
  lastMs = 0,
  locked = false,
  lastWalkTry = 0,
  lastWalkMsg = 0,
  announced = false
}

_G.phonevrState = state

local udp
local bridgeTried = false
local menuOpen = false
local menuPtr = nil
local bridgeStatus = 'finestra Phone VR in avvio'
local lastStatusRead = 0

local function nowMs()
  if Engine and Engine.Platform and Engine.Platform.getSystemTimeMS then
    return Engine.Platform.getSystemTimeMS()
  end
  return math.floor(os.clock() * 1000)
end

local function userPath()
  local user = FS and FS.getUserPath and FS:getUserPath() or ''
  user = tostring(user):gsub('/', '\\')
  if user ~= '' and user:sub(-1) ~= '\\' then user = user .. '\\' end
  return user
end

local function say(text, seconds)
  if guihooks and guihooks.message then
    guihooks.message(text, seconds or 4, 'phonevr')
  end
end

local function socketLib()
  if socket and socket.udp then return socket end
  local ok, lib = pcall(require, 'socket')
  if ok and lib and lib.udp then return lib end
  return nil
end

local function openSocket()
  if udp then return true end
  local lib = socketLib()
  if not lib then
    log('E', logTag, 'LuaSocket non disponibile')
    return false
  end
  local sock = lib.udp()
  if not sock then return false end
  local result, err = sock:setsockname('127.0.0.1', PORT)
  if result == nil then
    log('E', logTag, 'Porta UDP ' .. PORT .. ' occupata: ' .. tostring(err))
    return false
  end
  sock:settimeout(0)
  udp = sock
  log('I', logTag, 'In ascolto su 127.0.0.1:' .. PORT)
  return true
end

local function bridgeAlreadyUp(lib)
  local tcp = lib.tcp and lib.tcp()
  if not tcp then return false end
  tcp:settimeout(0.3)
  local ok = tcp:connect('127.0.0.1', 9770)
  tcp:close()
  return ok ~= nil
end

local function launchBridge()
  if bridgeTried then return end
  bridgeTried = true
  local lib = socketLib()
  if lib and bridgeAlreadyUp(lib) then
    log('I', logTag, 'Ponte telefono gia attivo')
    return
  end
  local user = userPath()
  local bat = user .. 'phonevr\\avvia-phone-vr.bat'
  local handle = io.open(bat, 'r')
  if not handle then
    log('W', logTag, 'Launcher non trovato: ' .. bat)
    return
  end
  handle:close()
  local dir = user .. 'phonevr'
  log('I', logTag, 'Avvio il ponte del telefono')
  os.execute('cmd /c start "Phone VR" /D "' .. dir .. '" avvia-phone-vr.bat')
end

local function pullUdp()
  if not udp then return end
  for _ = 1, 64 do
    local data = udp:receivefrom(256)
    if not data then break end
    local yaw, pitch, roll, active, cal = string.match(data, '^pv1,([^,]*),([^,]*),([^,]*),([^,]*),([^,]*)')
    if yaw then
      local was = state.connected
      state.yaw = tonumber(yaw) or 0
      state.pitch = tonumber(pitch) or 0
      state.roll = tonumber(roll) or 0
      state.connected = active == '1'
      if cal == '1' or (state.connected and not was) then
        state.calibrate = true
        state.haveOrigin = false
      end
      if was and not state.connected then
        state.haveOrigin = false
      end
      state.lastMs = nowMs()
    end
  end
end

local function setLocked(on)
  if not core_input_actionFilter then return end
  if on and not state.locked then
    local templates = core_input_actionFilter.getActionTemplates and core_input_actionFilter.getActionTemplates()
    if templates and templates.gameCam then
      core_input_actionFilter.setGroup('phonevr_cam', templates.gameCam)
      core_input_actionFilter.addAction('phonevr', 'phonevr_cam', true)
    end
    core_input_actionFilter.addAction('phonevr', 'toggleWalkingMode', true)
    state.locked = true
  elseif not on and state.locked then
    core_input_actionFilter.clear('phonevr')
    state.locked = false
  end
end

local function ensureWalking()
  if not levelLoaded or not gameplay_walk or not gameplay_walk.isWalking then return end
  if gameplay_walk.isWalking() then
    if core_camera and core_camera.setCameraUnicycleZoom then
      core_camera.setCameraUnicycleZoom(0, 0)
    end
    return
  end
  local t = nowMs()
  if t - state.lastWalkTry < 800 then return end
  state.lastWalkTry = t
  local slow = gameplay_walk.isAtParkingSpeed and gameplay_walk.isAtParkingSpeed()
  local ok = gameplay_walk.setWalkingMode(true, nil, nil, slow == true)
  if not ok and t - state.lastWalkMsg > 4000 then
    state.lastWalkMsg = t
    say('Phone VR: ferma il veicolo per scendere e camminare', 4)
  end
end

local function writeCommand(text)
  local handle = io.open(userPath() .. 'phonevr\\command.txt', 'w')
  if not handle then return end
  handle:write(text)
  handle:close()
end

local function refreshBridgeStatus()
  local now = nowMs()
  if now - lastStatusRead < 500 then return end
  lastStatusRead = now
  local handle = io.open(userPath() .. 'phonevr\\status.json', 'r')
  if not handle then
    bridgeStatus = 'finestra Phone VR in avvio'
    return
  end
  local body = handle:read('*a')
  handle:close()
  local ok, data = pcall(json.decode, body)
  if ok and type(data) == 'table' and data.usb and data.usb ~= '' then
    bridgeStatus = tostring(data.usb)
  else
    bridgeStatus = 'ponte attivo'
  end
end

local function drawMenu()
  local imgui = ui_imgui
  if not imgui or not menuOpen then return end
  if not menuPtr then menuPtr = imgui.BoolPtr(true) end
  local flags = imgui.WindowFlags_AlwaysAutoResize or 0
  local shown = imgui.Begin('Phone VR', menuPtr, flags)
  if shown then
    imgui.Text('BeamNG e\' aperto.')
    if state.connected then
      imgui.Text('Telefono: collegato, visore attivo.')
    else
      imgui.Text('Telefono: in attesa del visore.')
    end
    imgui.Text('Collegamento: ' .. bridgeStatus)
    imgui.Text('Maiusc+L chiude il menu.')
    imgui.Text('Sul telefono installa Phone VR.apk e tieni il cavo USB.')
    if imgui.Button('Centra lo sguardo') then
      writeCommand('recenter')
    end
    if imgui.Button('Riapri il collegamento') then
      bridgeTried = false
      pcall(launchBridge)
    end
    if imgui.Button('Chiudi') then
      menuOpen = false
      menuPtr[0] = false
    end
  end
  imgui.End()
  if menuPtr and not menuPtr[0] then menuOpen = false end
end

local function toggleMenu()
  menuOpen = not menuOpen
  if menuPtr then menuPtr[0] = menuOpen end
end

local function onUpdate()
  pullUdp()
  if state.connected and nowMs() - state.lastMs > 600 then
    state.connected = false
    state.haveOrigin = false
  end
  if state.connected then
    setLocked(true)
    ensureWalking()
    if not state.announced then
      say('Phone VR attivo. Prima persona, a piedi. Muovi il telefono per guardare.', 6)
      state.announced = true
    end
  else
    if state.locked then
      setLocked(false)
      say('Phone VR staccato. Puoi guidare di nuovo.', 3)
    end
    state.announced = false
  end
  refreshBridgeStatus()
  drawMenu()
end

local function onClientEndMission()
  state.haveOrigin = false
  state.calibrate = false
end

local function onExtensionLoaded()
  openSocket()
  pcall(launchBridge)
  say('Phone VR pronto. Maiusc+L apre il menu.', 6)
  log('I', logTag, 'Phone VR caricato')
  return true
end

M.toggleMenu = toggleMenu
M.onExtensionLoaded = onExtensionLoaded
M.onUpdate = onUpdate
M.onClientEndMission = onClientEndMission

return M
