// Derived from mineflayer-pathfinder 2.4.5 index.js (MIT, Karang).
// See hardcore-pathfinder.LICENSE. Keep identical to the pinned runtime
// except for exact-goal admission, owner-safe publication and input-only stopping.
const dependency = require('node:module').createRequire(require.resolve('mineflayer-pathfinder'))
if (dependency('./package.json').version !== '2.4.5') {
  throw new Error('Hardcore path result gate requires mineflayer-pathfinder 2.4.5')
}
const { performance } = require('perf_hooks')

const AStar = dependency('./lib/astar')
const Move = dependency('./lib/move')
const Movements = dependency('./lib/movements')
const gotoUtil = dependency('./lib/goto')
const Lock = dependency('./lib/lock')

const Vec3 = dependency('vec3').Vec3

const Physics = dependency('./lib/physics')
const nbt = dependency('prismarine-nbt')
const interactableBlocks = dependency('./lib/interactable.json')

function inject (bot) {
  const waterType = bot.registry.blocksByName.water.id
  const lavaType = bot.registry.blocksByName.lava.id
  const fluidTypes = new Set(['water', 'lava', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']
    .map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger))
  const unsafeArrival = new Set(['fire', 'soul_fire', 'magma_block', 'powder_snow', 'cactus',
    'campfire', 'soul_campfire', 'sweet_berry_bush', 'pointed_dripstone', 'wither_rose']
    .map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger))
  const ordinaryBody = new Set(['air', 'cave_air', 'void_air']
    .map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger))
  const driveKeys = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']
  const ordinaryFloors = new Set(['bedrock', 'stone', 'cobblestone', 'deepslate', 'cobbled_deepslate',
    'tuff', 'andesite', 'diorite', 'granite', 'grass_block', 'dirt', 'stone_bricks',
    'netherrack', 'nether_bricks', 'end_stone', 'end_stone_bricks', 'obsidian']
    .map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger))
  const ladderId = bot.registry.blocksByName.ladder.id
  const vineId = bot.registry.blocksByName.vine.id
  let stateMovements = new Movements(bot)
  let stateGoal = null
  let exactRun = null
  let planRevision = 0
  let astarContext = null
  let astartTimedout = false
  let dynamicGoal = false
  let path = []
  let pathUpdated = false
  let digging = false
  let placing = false
  let placingBlock = null
  let lastNodeTime = performance.now()
  let returningPos = null
  let stopPathing = false
  const physics = new Physics(bot)
  const lockPlaceBlock = new Lock()
  const lockEquipItem = new Lock()
  const lockUseBlock = new Lock()

  bot.pathfinder = {}

  bot.pathfinder.thinkTimeout = 5000 // ms
  bot.pathfinder.tickTimeout = 40 // ms, amount of thinking per tick (max 50 ms)
  bot.pathfinder.searchRadius = -1 // in blocks, limits of the search area, -1: don't limit the search
  bot.pathfinder.enablePathShortcut = false // disabled by default as it can cause bugs in specific configurations
  bot.pathfinder.LOSWhenPlacingBlocks = true

  bot.pathfinder.bestHarvestTool = (block) => {
    const availableTools = bot.inventory.items()
    const effects = bot.entity.effects

    let fastest = Number.MAX_VALUE
    let bestTool = null
    for (const tool of availableTools) {
      const enchants = (tool && tool.nbt) ? nbt.simplify(tool.nbt).Enchantments : []
      const digTime = block.digTime(tool ? tool.type : null, false, false, false, enchants, effects)
      if (digTime < fastest) {
        fastest = digTime
        bestTool = tool
      }
    }

    return bestTool
  }

  bot.pathfinder.getPathTo = (movements, goal, timeout) => {
    const revision = planRevision
    const exact = exactRun?.goal === goal
    const generator = bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout, exact })
    const { value: { result, astarContext: context } } = generator.next()
    if (revision === planRevision) astarContext = context
    return result
  }

  bot.pathfinder.getPathFromTo = function * (movements, startPos, goal, options = {}) {
    const optimizePath = options.optimizePath ?? true
    const resetEntityIntersects = options.resetEntityIntersects ?? true
    const timeout = options.timeout ?? bot.pathfinder.thinkTimeout
    const tickTimeout = options.tickTimeout ?? bot.pathfinder.tickTimeout
    const searchRadius = options.searchRadius ?? bot.pathfinder.searchRadius
    let start
    if (options.startMove) {
      start = options.startMove
    } else {
      const p = startPos.floored()
      const dy = startPos.y - p.y
      const b = bot.blockAt(p) // The block we are standing in
      // Offset the floored bot position by one if we are standing on a block that has not the full height but is solid
      const offset = (b && dy > 0.001 && bot.entity.onGround && !stateMovements.emptyBlocks.has(b.type)) ? 1 : 0
      start = new Move(p.x, p.y + offset, p.z, movements.countScaffoldingItems(), 0)
    }
    if (movements.allowEntityDetection) {
      if (resetEntityIntersects) {
        movements.clearCollisionIndex()
      }
      movements.updateCollisionIndex()
    }
    const astarContext = new AStar(start, movements, goal, timeout, tickTimeout, searchRadius)
    let result = astarContext.compute()
    if (optimizePath) result.path = renderPath(result.path, options.exact)
    yield { result, astarContext }
    while (result.status === 'partial') {
      result = astarContext.compute()
      if (optimizePath) result.path = renderPath(result.path, options.exact)
      yield { result, astarContext }
    }
  }

  Object.defineProperties(bot.pathfinder, {
    goal: {
      get () {
        return stateGoal
      }
    },
    movements: {
      get () {
        return stateMovements
      }
    }
  })

  function detectDiggingStopped () {
    digging = false
    bot.removeAllListeners('diggingAborted', detectDiggingStopped)
    bot.removeAllListeners('diggingCompleted', detectDiggingStopped)
  }

  function resetPath (reason, clearStates = true) {
    const revision = ++planRevision
    const announceReset = !stopPathing && path.length > 0
    const clearExactDrive = !!exactRun && path.length > 0
    // Empty before notifying so a reentrant owner doesn't re-announce our path.
    path = []
    if (announceReset) bot.emit('path_reset', reason)
    if (revision !== planRevision) return
    if (digging) {
      bot.on('diggingAborted', detectDiggingStopped)
      bot.on('diggingCompleted', detectDiggingStopped)
      bot.stopDigging()
    }
    placing = false
    pathUpdated = false
    astarContext = null
    lockEquipItem.release()
    lockPlaceBlock.release()
    lockUseBlock.release()
    stateMovements.clearCollisionIndex()
    if (clearStates || clearExactDrive) bot.clearControlStates()
    if (stopPathing) return stop()
  }

  function exactError (name, message) {
    const err = new Error(message)
    err.name = name
    return err
  }

  function settleExact (run, err) {
    if (!run || run.done) return
    run.done = true
    clearTimeout(run.timer)
    if (err) run.reject(err)
    else run.resolve()
  }

  function assignGoal (goal, dynamic, run = null) {
    const previous = exactRun
    const revision = ++planRevision
    exactRun = run
    stateGoal = goal
    dynamicGoal = dynamic
    if (previous !== run) settleExact(previous, exactError('GoalChanged', 'path interrupted'))
    bot.emit('goal_updated', goal, dynamic)
    if (revision === planRevision) resetPath('goal_updated')
  }

  function retireArrival (run, err) {
    if (exactRun !== run || stateGoal !== run.goal) return
    exactRun = null
    stateGoal = null
    dynamicGoal = false
    path = []
    astarContext = null
    astartTimedout = false
    pathUpdated = false
    ++planRevision
    try {
      if (err) bot.emit('goal_updated', null, false)
      else bot.emit('goal_reached', run.goal)
    } finally {
      settleExact(run, err)
    }
  }

  function rejectExact (run, name, message) {
    if (exactRun !== run || stateGoal !== run.goal) return
    const err = exactError(name, message)
    // A passive arrival already released its own inputs and has no path.
    // Retire that request without resetting any later actor's controls.
    if (run.arriving) return retireArrival(run, err)
    exactRun = null
    assignGoal(null, false)
    settleExact(run, err)
  }

  bot.pathfinder.setGoal = (goal, dynamic = false) => assignGoal(goal, dynamic)

  // Opt in from goal-directed Hardcore abilities only. Raw setGoal/goto,
  // dynamic goals and their explicitly chosen partial behavior are unchanged.
  bot.pathfinder.gotoExact = (goal, timeoutMs) => {
    if (stateGoal || path.length || digging || placing || returningPos || stopPathing) {
      return Promise.reject(exactError('GoalBusy', 'pathfinder busy'))
    }
    if (!goal || typeof goal.isEnd !== 'function' ||
        !Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      return Promise.reject(exactError('GoalInvalid', 'invalid exact path request'))
    }
    return new Promise((resolve, reject) => {
      const run = { goal, resolve, reject }
      run.timer = setTimeout(() => rejectExact(run, 'Timeout', 'pathfinder timeout'), timeoutMs)
      assignGoal(goal, false, run)
    })
  }

  bot.pathfinder.setMovements = (movements) => {
    stateMovements = movements
    if (exactRun) rejectExact(exactRun, 'MovementsChanged', 'path interrupted')
    else resetPath('movements_updated')
  }

  bot.pathfinder.isMoving = () => path.length > 0
  bot.pathfinder.isMining = () => digging
  bot.pathfinder.isBuilding = () => placing

  bot.pathfinder.goto = (goal) => {
    return gotoUtil(bot, goal)
  }

  bot.pathfinder.stop = () => {
    if (exactRun) rejectExact(exactRun, 'PathStopped', 'path interrupted')
    else stopPathing = true
  }

  bot.on('physicsTick', monitorMovement)
  for (const event of ['death', 'respawn', 'end']) bot.on(event, () => {
    if (exactRun) rejectExact(exactRun, 'WorldChanged', 'path interrupted')
  })

  function renderPath (nodes, exact) {
    // A* keeps references to Move objects. Rendering mutates x/y/z and the
    // executor consumes edit arrays. Never feed these changes back to A*.
    const path = exact ? nodes.map(node => Object.assign(Object.create(Object.getPrototypeOf(node)), node, {
      toBreak: node.toBreak.slice(),
      toPlace: node.toPlace.slice()
    })) : nodes
    return postProcessPath(path)
  }

  function postProcessPath (path) {
    for (let i = 0; i < path.length; i++) {
      const curPoint = path[i]
      if (curPoint.toBreak.length > 0 || curPoint.toPlace.length > 0) break
      const b = bot.blockAt(new Vec3(curPoint.x, curPoint.y, curPoint.z))
      if (b && (b.type === waterType || ((b.type === ladderId || b.type === vineId) && i + 1 < path.length && path[i + 1].y < curPoint.y))) {
        curPoint.x = Math.floor(curPoint.x) + 0.5
        curPoint.y = Math.floor(curPoint.y)
        curPoint.z = Math.floor(curPoint.z) + 0.5
        continue
      }
      let np = getPositionOnTopOf(b)
      if (np === null) np = getPositionOnTopOf(bot.blockAt(new Vec3(curPoint.x, curPoint.y - 1, curPoint.z)))
      if (np) {
        curPoint.x = np.x
        curPoint.y = np.y
        curPoint.z = np.z
      } else {
        curPoint.x = Math.floor(curPoint.x) + 0.5
        curPoint.y = curPoint.y - 1
        curPoint.z = Math.floor(curPoint.z) + 0.5
      }
    }

    if (!bot.pathfinder.enablePathShortcut || stateMovements.exclusionAreasStep.length !== 0 || path.length === 0) return path

    const newPath = []
    let lastNode = bot.entity.position
    for (let i = 1; i < path.length; i++) {
      const node = path[i]
      if (Math.abs(node.y - lastNode.y) > 0.5 || node.toBreak.length > 0 || node.toPlace.length > 0 || !physics.canStraightLineBetween(lastNode, node)) {
        newPath.push(path[i - 1])
        lastNode = path[i - 1]
      }
    }
    newPath.push(path[path.length - 1])
    return newPath
  }

  function pathFromPlayer (path) {
    if (path.length === 0) return
    let minI = 0
    let minDistance = 1000
    for (let i = 0; i < path.length; i++) {
      const node = path[i]
      if (node.toBreak.length !== 0 || node.toPlace.length !== 0) break
      const dist = bot.entity.position.distanceSquared(node)
      if (dist < minDistance) {
        minDistance = dist
        minI = i
      }
    }
    // check if we are between 2 nodes
    const n1 = path[minI]
    // check if node already reached
    const dx = n1.x - bot.entity.position.x
    const dy = n1.y - bot.entity.position.y
    const dz = n1.z - bot.entity.position.z
    const reached = Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && Math.abs(dy) < 1
    if (minI + 1 < path.length && n1.toBreak.length === 0 && n1.toPlace.length === 0) {
      const n2 = path[minI + 1]
      const d2 = bot.entity.position.distanceSquared(n2)
      const d12 = n1.distanceSquared(n2)
      minI += d12 > d2 || reached ? 1 : 0
    }

    path.splice(0, minI)
  }

  function isPositionNearPath (pos, path) {
    let prevNode = null
    for (const node of path) {
      let comparisonPoint = null
      if (
        prevNode === null ||
        (
          Math.abs(prevNode.x - node.x) <= 2 &&
          Math.abs(prevNode.y - node.y) <= 2 &&
          Math.abs(prevNode.z - node.z) <= 2
        )
      ) {
        // Unoptimized path, or close enough to last point
        // to just check against the current point
        comparisonPoint = node
      } else {
        // Optimized path - the points are far enough apart
        //   that we need to check the space between them too

        // First, a quick check - if point it outside the path
        // segment's AABB, then it isn't near.
        const minBound = prevNode.min(node)
        const maxBound = prevNode.max(node)
        if (
          pos.x - 0.5 < minBound.x - 1 ||
          pos.x - 0.5 > maxBound.x + 1 ||
          pos.y - 0.5 < minBound.y - 2 ||
          pos.y - 0.5 > maxBound.y + 2 ||
          pos.z - 0.5 < minBound.z - 1 ||
          pos.z - 0.5 > maxBound.z + 1
        ) {
          continue
        }

        comparisonPoint = closestPointOnLineSegment(pos, prevNode, node)
      }

      const dx = Math.abs(comparisonPoint.x - pos.x - 0.5)
      const dy = Math.abs(comparisonPoint.y - pos.y - 0.5)
      const dz = Math.abs(comparisonPoint.z - pos.z - 0.5)
      if (dx <= 1 && dy <= 2 && dz <= 1) return true

      prevNode = node
    }

    return false
  }

  function closestPointOnLineSegment (point, segmentStart, segmentEnd) {
    const segmentLength = segmentEnd.minus(segmentStart).norm()

    if (segmentLength === 0) {
      return segmentStart
    }

    // t is like an interpolation from segmentStart to segmentEnd
    //  for the closest point on the line
    let t = (point.minus(segmentStart)).dot(segmentEnd.minus(segmentStart)) / segmentLength

    // bound t to be on the segment
    t = Math.max(0, Math.min(1, t))

    return segmentStart.plus(segmentEnd.minus(segmentStart).scaled(t))
  }

  // Return the average x/z position of the highest standing positions
  // in the block.
  function getPositionOnTopOf (block) {
    if (!block || block.shapes.length === 0) return null
    const p = new Vec3(0.5, 0, 0.5)
    let n = 1
    for (const shape of block.shapes) {
      const h = shape[4]
      if (h === p.y) {
        p.x += (shape[0] + shape[3]) / 2
        p.z += (shape[2] + shape[5]) / 2
        n++
      } else if (h > p.y) {
        n = 2
        p.x = 0.5 + (shape[0] + shape[3]) / 2
        p.y = h
        p.z = 0.5 + (shape[2] + shape[5]) / 2
      }
    }
    p.x /= n
    p.z /= n
    return block.position.plus(p)
  }

  // Release normal inputs. Only the player's physics may brake or move it.
  function fullStop () {
    bot.clearControlStates()
  }

  function moveToEdge (refBlock, edge) {
    // If allowed turn instantly should maybe be a bot option
    const allowInstantTurn = false
    function getViewVector (pitch, yaw) {
      const csPitch = Math.cos(pitch)
      const snPitch = Math.sin(pitch)
      const csYaw = Math.cos(yaw)
      const snYaw = Math.sin(yaw)
      return new Vec3(-snYaw * csPitch, snPitch, -csYaw * csPitch)
    }
    // Target viewing direction while approaching edge
    // The Bot approaches the edge while looking in the opposite direction from where it needs to go
    // The target Pitch angle is roughly the angle the bot has to look down for when it is in the position
    // to place the next block
    const targetBlockPos = refBlock.offset(edge.x + 0.5, edge.y, edge.z + 0.5)
    const targetPosDelta = bot.entity.position.clone().subtract(targetBlockPos)
    const targetYaw = Math.atan2(-targetPosDelta.x, -targetPosDelta.z)
    const targetPitch = -1.421
    const viewVector = getViewVector(targetPitch, targetYaw)
    // While the bot is not in the right position rotate the view and press back while crouching
    if (bot.entity.position.distanceTo(refBlock.clone().offset(edge.x + 0.5, 1, edge.z + 0.5)) > 0.4) {
      bot.lookAt(bot.entity.position.offset(viewVector.x, viewVector.y, viewVector.z), allowInstantTurn)
      bot.setControlState('sneak', true)
      bot.setControlState('back', true)
      return false
    }
    bot.setControlState('back', false)
    return true
  }

  function moveToBlock (pos) {
    // minDistanceSq = Min distance sqrt to the target pos were the bot is centered enough to place blocks around him
    const minDistanceSq = 0.2 * 0.2
    const targetPos = pos.clone().offset(0.5, 0, 0.5)
    if (bot.entity.position.distanceSquared(targetPos) > minDistanceSq) {
      bot.lookAt(targetPos)
      bot.setControlState('forward', true)
      return false
    }
    bot.setControlState('forward', false)
    return true
  }

  function stop () {
    const run = exactRun
    const revision = ++planRevision
    exactRun = null
    stopPathing = false
    stateGoal = null
    path = []
    astarContext = null
    astartTimedout = false
    pathUpdated = false
    settleExact(run, exactError('PathStopped', 'path interrupted'))
    bot.emit('path_stop')
    if (revision === planRevision) fullStop()
  }

  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (!oldBlock || !newBlock) return
    if (isPositionNearPath(oldBlock.position, path) && oldBlock.type !== newBlock.type) {
      resetPath('block_updated', false)
    }
  })

  bot.on('chunkColumnLoad', (chunk) => {
    // Reset only if the new chunk is adjacent to a visited chunk
    if (astarContext) {
      const cx = chunk.x >> 4
      const cz = chunk.z >> 4
      if (astarContext.visitedChunks.has(`${cx - 1},${cz}`) ||
          astarContext.visitedChunks.has(`${cx},${cz - 1}`) ||
          astarContext.visitedChunks.has(`${cx + 1},${cz}`) ||
          astarContext.visitedChunks.has(`${cx},${cz + 1}`)) {
        resetPath('chunk_loaded', false)
      }
    }
  })

  function publishPath (result, revision, contextGoal) {
    if (revision !== planRevision || contextGoal !== stateGoal) return false
    const status = result.status
    const run = exactRun
    const medium = run && status === 'success' ? endpointMedium(result.path.at(-1)) : null
    bot.emit('path_update', result)
    // An event listener may have installed a new goal/profile. The old
    // computation must never repopulate its path, even with an empty result.
    if (revision !== planRevision || contextGoal !== stateGoal || exactRun !== run) return false
    if (run && status !== 'success') {
      path = []
      astartTimedout = status === 'partial'
      pathUpdated = true
      if (!astartTimedout) {
        const timeout = status === 'timeout'
        rejectExact(run, timeout ? 'Timeout' : 'NoPath', timeout ? 'pathfinder timeout' : 'no path')
      }
      return false
    }
    if (run) run.medium = medium
    path = result.path
    astartTimedout = status === 'partial'
    pathUpdated = true
    return true
  }

  function endpointMedium (node) {
    if (!node || ![node.x, node.y, node.z].every(Number.isFinite)) return null
    const cell = new Vec3(node.x, node.y, node.z).floored()
    const type = bot.blockAt(cell, false)?.type
    return type === waterType || type === ladderId || type === vineId ? { cell, type } : null
  }

  function arrivalSpace (entity, speed, land) {
    const p = entity.position
    const eps = 1e-6
    // Pinned ordinary full land: passive damping is .6 * .91. The observed
    // velocity is applied before friction, so s/(1-.546) bounds the tail.
    // Prove all of that hull stays over the same ordinary support and cell.
    const half = 0.3 + speed / (1 - 0.546)
    const x0 = p.x - half, x1 = p.x + half
    const z0 = p.z - half, z1 = p.z + half
    const a = Math.floor(x0 - eps), b = Math.floor(x1 + eps)
    const c = Math.floor(z0 - eps), d = Math.floor(z1 + eps)
    if (speed > 0 && (a !== b || c !== d)) return false
    const head = p.y + Math.max(1.8, entity.height || 0)
    let support = false
    for (let x = a; x <= b; ++x) for (let z = c; z <= d; ++z) {
      for (let y = Math.floor(p.y - eps); y <= Math.floor(head + eps); ++y) {
        const block = bot.blockAt(new Vec3(x, y, z), false)
        if (!block?.shapes || block.type === lavaType || unsafeArrival.has(block.type) ||
          (land && (fluidTypes.has(block.type) || block.isWaterlogged))) return false
        if (speed > 0 && y + 1 > p.y && y < head && !ordinaryBody.has(block.type)) return false
        for (const [lx, ly, lz, hx, hy, hz] of block.shapes) {
          if (x + hx <= x0 || x + lx >= x1 || z + hz <= z0 || z + lz >= z1) continue
          if (Math.abs(y + hy - p.y) <= eps) {
            if (speed === 0 || (ordinaryFloors.has(block.type) && lx === 0 && ly === 0 && lz === 0 &&
              hx === 1 && hy === 1 && hz === 1)) support = true
          } else if (y + hy > p.y + eps && y + ly < head - eps) return false
        }
      }
    }
    return !land || support
  }

  function groundedArrival (entity) {
    const { velocity: v, onGround, isInWater, isInLava } = entity
    if (onGround !== true || isInWater || isInLava || bot.jumpQueued !== false ||
      !(v.y <= 0 && Number.isFinite(v.y))) return false
    const speed = Math.max(Math.abs(v.x), Math.abs(v.z))
    if (!(speed <= 0.01)) return false
    if (speed > 0 && (bot.version !== '1.21.1' || v.y < -0.09 || v.y > -0.01 ||
      entity.elytraFlying || Object.keys(entity.effects || {}).length !== 0)) return false
    return arrivalSpace(entity, speed, true)
  }

  function finishExactArrival (run) {
    if (exactRun !== run || stateGoal !== run.goal) return
    if (driveKeys.some(key => bot.getControlState(key))) {
      rejectExact(run, 'DriveChanged', 'path interrupted')
      return
    }
    const e = bot.entity
    const cell = e.position.floored()
    const at = bot.blockAt(cell, false)
    if (!at) return
    // Only the admitted terminal tile (or the explicitly named initial
    // tile) may prove a swim/climb. A dry route drifting into fluid cannot.
    const medium = run.medium
    const inMedium = medium && cell.equals(medium.cell) && at.type === medium.type &&
      (at.type === waterType ? e.isInWater === true : Math.abs(e.velocity.y) <= 0.15) &&
      arrivalSpace(e, 0, false)
    if (!inMedium && !groundedArrival(e)) return
    const revision = planRevision
    const arrived = run.goal.isEnd(cell)
    if (revision !== planRevision || exactRun !== run || stateGoal !== run.goal) return
    if (!arrived) return rejectExact(run, 'UnconfirmedArrival', 'path interrupted')
    retireArrival(run)
  }

  function reachedGoal () {
    const goal = stateGoal
    const run = exactRun
    if (!run) {
      const revision = planRevision
      bot.emit('goal_reached', goal)
      if (revision !== planRevision) return
      stateGoal = null
      fullStop()
      return
    }

    // No computed path means only an explicitly named coordinate can
    // establish a special endpoint; this is not inferred from our feet.
    if (run.medium === undefined) run.medium = endpointMedium(goal)
    run.arriving = true
    fullStop()
    // Subsequent physics ticks, not our control release, establish a landing.
    // Do not renew the run's deadline or touch a different owner.
    finishExactArrival(run)
  }

  function knownWaterArrival (run, point) {
    const e = bot.entity
    const { position: p, velocity: v } = e
    const cell = p.floored()
    // Only the already supported final native cell of an owned, axial,
    // ordinary dry approach. No new goal, turns, or velocity adjustments.
    if (run.medium !== null || !cell.equals(new Vec3(point.x, point.y, point.z).floored()) ||
      bot.version !== '1.21.1' || e.onGround !== true || e.isInWater || e.isInLava ||
      e.elytraFlying || Object.keys(e.effects || {}).length !== 0 || p.y !== cell.y ||
      bot.jumpQueued !== false || !bot.getControlState('forward') ||
      ['back', 'left', 'right', 'jump', 'sneak'].some(key => bot.getControlState(key))) return false

    const axis = Math.abs(v.x) > Math.abs(v.z) ? 'x' : 'z'
    const side = axis === 'x' ? 'z' : 'x'
    const sign = Math.sign(v[axis])
    if (!(Math.abs(v[side]) <= 0.001 && Math.abs(v[axis]) >= 0.02 && Math.abs(v[axis]) <= 0.18 &&
      (point[axis] - p[axis]) * sign > 0.35)) return false
    const adjacent = cell.offset(axis === 'x' ? sign : 0, 0, axis === 'z' ? sign : 0)
    if (bot.blockAt(adjacent, false)?.type !== waterType) return false
    const tail = p.offset(v.x / (1 - 0.546), 0, v.z / (1 - 0.546))
    if (!tail.floored().equals(cell)) return false

    // Entire directional swept hull over unchanged full ordinary support.
    // If already touching water, or unknown/late/partial, do not claim a
    // preventable safe stop from this observation.
    const half = 0.3 + 1e-6
    const loX = Math.floor(Math.min(p.x, tail.x) - half)
    const hiX = Math.floor(Math.max(p.x, tail.x) + half)
    const loZ = Math.floor(Math.min(p.z, tail.z) - half)
    const hiZ = Math.floor(Math.max(p.z, tail.z) + half)
    const head = Math.floor(cell.y + Math.max(1.8, e.height || 0))
    for (let x = loX; x <= hiX; ++x) for (let z = loZ; z <= hiZ; ++z) {
      const floor = bot.blockAt(new Vec3(x, cell.y - 1, z), false)
      if (!floor || !ordinaryFloors.has(floor.type) || floor.isWaterlogged ||
        floor.shapes?.length !== 1 || floor.shapes[0].join(',') !== '0,0,0,1,1,1') return false
      for (let y = cell.y; y <= head; ++y) {
        if (!ordinaryBody.has(bot.blockAt(new Vec3(x, y, z), false)?.type)) return false
      }
    }
    const revision = planRevision
    if (!run.goal.isEnd(cell) || revision !== planRevision || exactRun !== run || stateGoal !== run.goal) return false
    // A native prior impulse may leave stale onGround while zeroing vy.
    // Then the next collision can miss the ground and passive damping is
    // not .546. Already at the goal by water, stop applying input anyway,
    // but do not claim a certified landing on such an uncertain footprint.
    return v.y >= -0.09 && v.y <= -0.01 ? 'supported' : 'unconfirmed'
  }

  function monitorMovement () {
    // Test freemotion
    if (stateMovements && stateMovements.allowFreeMotion && stateGoal && stateGoal.entity) {
      const target = stateGoal.entity
      if (physics.canStraightLine([target.position])) {
        bot.lookAt(target.position.offset(0, 1.6, 0))

        if (target.position.distanceSquared(bot.entity.position) > stateGoal.rangeSq) {
          bot.setControlState('forward', true)
        } else {
          bot.clearControlStates()
        }
        return
      }
    }
    if (stateGoal) {
      if (!stateGoal.isValid()) {
        stop()
      } else if (stateGoal.hasChanged()) {
        if (exactRun) {
          exactRun.arriving = false
          exactRun.medium = undefined
        }
        resetPath('goal_moved', false)
      }
    }

    if (exactRun?.arriving) {
      finishExactArrival(exactRun)
      return
    }

    if (astarContext && astartTimedout) {
      const revision = planRevision
      const contextGoal = astarContext.goal
      const results = astarContext.compute()
      results.path = renderPath(results.path, !!exactRun)
      pathFromPlayer(results.path)
      if (!publishPath(results, revision, contextGoal)) return
    }

    if (bot.pathfinder.LOSWhenPlacingBlocks && returningPos) {
      if (!moveToBlock(returningPos)) return
      returningPos = null
    }

    if (path.length === 0) {
      lastNodeTime = performance.now()
      if (stateGoal && stateMovements) {
        const owner = stateGoal
        const revision = planRevision
        const inside = owner.isEnd(bot.entity.position.floored())
        if (revision !== planRevision || owner !== stateGoal) return
        if (inside) {
          if (!dynamicGoal) reachedGoal()
        } else if (!pathUpdated) {
          const revision = planRevision
          const goal = stateGoal
          const results = bot.pathfinder.getPathTo(stateMovements, goal)
          if (!publishPath(results, revision, goal)) return
        }
      }
    }

    if (path.length === 0) {
      return
    }

    let nextPoint = path[0]
    const p = bot.entity.position

    // Handle digging
    if (digging || nextPoint.toBreak.length > 0) {
      if (!digging && bot.entity.onGround) {
        digging = true
        const b = nextPoint.toBreak.shift()
        const block = bot.blockAt(new Vec3(b.x, b.y, b.z), false)
        const tool = bot.pathfinder.bestHarvestTool(block)
        fullStop()

        const digBlock = () => {
          bot.dig(block, true)
            .catch(_ignoreError => {
              resetPath('dig_error')
            })
            .then(function () {
              lastNodeTime = performance.now()
              digging = false
            })
        }

        if (!tool) {
          digBlock()
        } else {
          bot.equip(tool, 'hand')
            .catch(_ignoreError => {})
            .then(() => digBlock())
        }
      }
      return
    }
    // Handle block placement
    // TODO: sneak when placing or make sure the block is not interactive
    if (placing || nextPoint.toPlace.length > 0) {
      if (!placing) {
        placing = true
        placingBlock = nextPoint.toPlace.shift()
        fullStop()
      }

      // Open gates or doors
      if (placingBlock?.useOne) {
        if (!lockUseBlock.tryAcquire()) return
        bot.activateBlock(bot.blockAt(new Vec3(placingBlock.x, placingBlock.y, placingBlock.z))).then(() => {
          lockUseBlock.release()
          placingBlock = nextPoint.toPlace.shift()
        }, err => {
          console.error(err)
          lockUseBlock.release()
        })
        return
      }
      const block = stateMovements.getScaffoldingItem()
      if (!block) {
        resetPath('no_scaffolding_blocks')
        return
      }
      if (bot.pathfinder.LOSWhenPlacingBlocks && placingBlock.y === bot.entity.position.floored().y - 1 && placingBlock.dy === 0) {
        if (!moveToEdge(new Vec3(placingBlock.x, placingBlock.y, placingBlock.z), new Vec3(placingBlock.dx, 0, placingBlock.dz))) return
      }
      let canPlace = true
      if (placingBlock.jump) {
        bot.setControlState('jump', true)
        canPlace = placingBlock.y + 1 < bot.entity.position.y
      }
      if (canPlace) {
        if (!lockEquipItem.tryAcquire()) return
        bot.equip(block, 'hand')
          .then(function () {
            lockEquipItem.release()
            const refBlock = bot.blockAt(new Vec3(placingBlock.x, placingBlock.y, placingBlock.z), false)
            if (!lockPlaceBlock.tryAcquire()) return
            if (interactableBlocks.includes(refBlock.name)) {
              bot.setControlState('sneak', true)
            }
            bot.placeBlock(refBlock, new Vec3(placingBlock.dx, placingBlock.dy, placingBlock.dz))
              .then(function () {
                // Dont release Sneak if the block placement was not successful
                bot.setControlState('sneak', false)
                if (bot.pathfinder.LOSWhenPlacingBlocks && placingBlock.returnPos) returningPos = placingBlock.returnPos.clone()
              })
              .catch(_ignoreError => {
                resetPath('place_error')
              })
              .then(() => {
                lockPlaceBlock.release()
                placing = false
                lastNodeTime = performance.now()
              })
          })
          .catch(_ignoreError => {})
      }
      return
    }

    if (exactRun && path.length === 1) {
      const run = exactRun
      const revision = planRevision
      const landing = knownWaterArrival(run, nextPoint)
      if (revision !== planRevision || exactRun !== run) return
      if (landing === 'unconfirmed') return rejectExact(run, 'UnconfirmedArrival', 'path interrupted')
      if (landing === 'supported') {
        path = []
        reachedGoal()
        return
      }
    }

    let dx = nextPoint.x - p.x
    const dy = nextPoint.y - p.y
    let dz = nextPoint.z - p.z
    if (Math.abs(dx) <= 0.35 && Math.abs(dz) <= 0.35 && Math.abs(dy) < 1) {
      // arrived at next point
      lastNodeTime = performance.now()
      if (stopPathing) {
        stop()
        return
      }
      path.shift()
      if (path.length === 0) { // done
        // If the block the bot is standing on is not a full block only checking for the floored position can fail as
        // the distance to the goal can get greater then 0 when the vector is floored.
        if (exactRun || (!dynamicGoal && stateGoal && (stateGoal.isEnd(p.floored()) || stateGoal.isEnd(p.floored().offset(0, 1, 0))))) {
          reachedGoal()
        } else fullStop()
        return
      }
      // not done yet
      nextPoint = path[0]
      if (nextPoint.toBreak.length > 0 || nextPoint.toPlace.length > 0) {
        fullStop()
        return
      }
      dx = nextPoint.x - p.x
      dz = nextPoint.z - p.z
    }

    bot.look(Math.atan2(-dx, -dz), 0)
    bot.setControlState('forward', true)
    bot.setControlState('jump', false)

    if (bot.entity.isInWater) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)
    } else if (stateMovements.allowSprinting && physics.canStraightLine(path, true)) {
      bot.setControlState('jump', false)
      bot.setControlState('sprint', true)
    } else if (stateMovements.allowSprinting && physics.canSprintJump(path)) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', true)
    } else if (physics.canStraightLine(path)) {
      bot.setControlState('jump', false)
      bot.setControlState('sprint', false)
    } else if (physics.canWalkJump(path)) {
      bot.setControlState('jump', true)
      bot.setControlState('sprint', false)
    } else {
      bot.setControlState('forward', false)
      bot.setControlState('sprint', false)
    }

    // check for futility
    if (performance.now() - lastNodeTime > 3500) {
      // should never take this long to go to the next node
      resetPath('stuck')
    }
  }
}

module.exports = {
  pathfinder: inject,
  Movements: dependency('./lib/movements'),
  goals: dependency('./lib/goals')
}
