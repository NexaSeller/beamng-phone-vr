-- Filtro camera: applica la testa del telefono dopo la camera a piedi.
-- L'ordine degli angoli e' quello della camera unicycle, cosi il corpo cammina dove guardi.

local C = {}
C.__index = C

local VFOV = 72
local logged = false

local function rotateEuler(x, y, z)
  local q = quat()
  q = quatFromEuler(0, z, 0) * q
  q = quatFromEuler(0, 0, x) * q
  q = quatFromEuler(y, 0, 0) * q
  return q
end

local function unicycleCam(data)
  if not data or not data.vid or not core_camera or not core_camera.getCameraDataById then return nil end
  local cams = core_camera.getCameraDataById(data.vid)
  return cams and cams.unicycle or nil
end

local function applyPose(data)
  local state = rawget(_G, 'phonevrState')
  if not state or not state.connected then return end
  if not data or not data.res or not data.res.rot then return end
  if not gameplay_walk or not gameplay_walk.isWalking or not gameplay_walk.isWalking() then return end

  local cam = unicycleCam(data)
  if state.calibrate or not state.haveOrigin then
    state.originYaw = (cam and cam.rotVec and cam.rotVec.x) or state.originYaw or 0
    state.haveOrigin = true
    state.calibrate = false
  end

  local pitch = math.max(-85, math.min(85, state.pitch or 0))
  local roll = math.max(-40, math.min(40, state.roll or 0))
  local yaw = (state.originYaw or 0) + (state.yaw or 0)
  local rot = rotateEuler(-math.rad(yaw), -math.rad(180 + pitch), math.rad(roll))
  if not rot or rot.x ~= rot.x then return end

  data.res.rot:set(rot)
  data.res.fov = VFOV

  if cam then
    if cam.rotVec then
      cam.rotVec:set(yaw, 180 + pitch, roll)
    else
      cam.rotVec = vec3(yaw, 180 + pitch, roll)
    end
  end

  if data.veh and data.veh.queueLuaCommand then
    data.veh:queueLuaCommand(string.format(
      "controller.getControllerSafe('playerController').setCameraControlData({cameraRotation = quat(%0.6f,%0.6f,%0.6f,%0.6f)})",
      rot.x, rot.y, rot.z, rot.w
    ))
  end
end

function C:init()
  self.isGlobal = true
  self.runningOrder = 0.9
  self.isFilter = true
  self.hidden = true
end

function C:update(data)
  local ok, err = pcall(applyPose, data)
  if not ok and not logged then
    logged = true
    log('E', 'phonevr', 'camera: ' .. tostring(err))
  end
  return true
end

return function(...)
  local o = ... or {}
  setmetatable(o, C)
  o:init()
  return o
end
