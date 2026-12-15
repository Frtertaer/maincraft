const { performance } = require('perf_hooks')
const { createTask } = require('mineflayer/lib/promise_utils')
const BlockFaces = require('prismarine-world').iterators.BlockFace
const { Vec3 } = require('vec3')

const leases = new WeakMap()
const installed = new WeakSet()

module.exports = inject
module.exports.createDigLease = createDigLease
module.exports.retireDigLease = retireDigLease

function createDigLease (bot) {
  if (!installed.has(bot)) throw new Error('Owned digging plugin is not installed')
  const request = Object.freeze(Object.create(null))
  leases.set(request, { bot, phase: 'fresh', wake: null, stop: null })
  return request
}

function retireDigLease (bot, request) {
  const lease = leases.get(request)
  if (!lease || lease.bot !== bot || lease.phase === 'retired' || lease.phase === 'closed') return false
  const { wake, stop } = lease
  lease.phase = 'retired'
  lease.wake = lease.stop = null
  if (wake) wake()
  if (stop) stop()
  return true
}

function closeDigLease (lease) {
  if (!lease || lease.phase === 'retired') return
  lease.phase = 'closed'
  lease.wake = lease.stop = null
}

function checkPending (lease) {
  if (lease && lease.phase !== 'pending') throw new Error('Digging request retired')
}

function inject (bot) {
  let swingInterval = null
  let waitTimeout = null

  let activeDig = null

  bot.targetDigBlock = null
  bot.targetDigFace = null
  bot.lastDigTime = null

  function dig (block, forceLook, digFace, request) {
    if (request === undefined) return digNative(block, forceLook, digFace)
    const lease = leases.get(request)
    if (!lease || lease.bot !== bot || lease.phase !== 'fresh') {
      return Promise.reject(new Error('Invalid or already-used digging request'))
    }
    lease.phase = 'pending'
    return digNative(block, forceLook, digFace, lease).finally(() => closeDigLease(lease))
  }

  async function digNative (block, forceLook, digFace, lease) {
    if (block === null || block === undefined) {
      throw new Error('dig was called with an undefined or null block')
    }

    if (!digFace || typeof digFace === 'function') {
      digFace = 'auto'
    }

    const waitTime = bot.digTime(block)
    if (waitTime === Infinity) {
      throw new Error(`dig time for ${block?.name ?? block} is Infinity`)
    }

    let face = 1 // Default (top)
    const setFace = value => {
      face = value
      if (!lease) bot.targetDigFace = value
    }
    setFace(face)

    const aim = (point, force) => {
      if (!lease) return bot.lookAt(point, force)
      checkPending(lease)
      const ended = new Promise(resolve => { lease.wake = resolve })
      return Promise.race([bot.lookAt(point, force), ended]).then(() => checkPending(lease))
    }

    if (forceLook !== 'ignore') {
      if (digFace?.x || digFace?.y || digFace?.z) {
        // Determine the block face the bot should mine
        if (digFace.x) {
          setFace(digFace.x > 0 ? BlockFaces.EAST : BlockFaces.WEST)
        } else if (digFace.y) {
          setFace(digFace.y > 0 ? BlockFaces.TOP : BlockFaces.BOTTOM)
        } else if (digFace.z) {
          setFace(digFace.z > 0 ? BlockFaces.SOUTH : BlockFaces.NORTH)
        }
        await aim(
          block.position.offset(0.5, 0.5, 0.5).offset(digFace.x * 0.5, digFace.y * 0.5, digFace.z * 0.5),
          forceLook
        )
      } else if (digFace === 'raycast') {
        // Check faces that could be seen from the current position. If the delta is smaller then 0.5 that means the
        // bot can most likely not see the face as the block is 1 block thick
        // this could be false for blocks that have a smaller bounding box than 1x1x1
        const dx = bot.entity.position.x - (block.position.x + 0.5)
        const dy = bot.entity.position.y + bot.entity.eyeHeight - (block.position.y + 0.5)
        const dz = bot.entity.position.z - (block.position.z + 0.5)
        // Check y first then x and z
        const visibleFaces = {
          y: Math.sign(Math.abs(dy) > 0.5 ? dy : 0),
          x: Math.sign(Math.abs(dx) > 0.5 ? dx : 0),
          z: Math.sign(Math.abs(dz) > 0.5 ? dz : 0)
        }
        const validFaces = []
        const closerBlocks = []
        for (const i in visibleFaces) {
          if (!visibleFaces[i]) continue // skip as this face is not visible
          // target position on the target block face. -> 0.5 + (current face) * 0.5
          const targetPos = block.position.offset(
            0.5 + (i === 'x' ? visibleFaces[i] * 0.5 : 0),
            0.5 + (i === 'y' ? visibleFaces[i] * 0.5 : 0),
            0.5 + (i === 'z' ? visibleFaces[i] * 0.5 : 0)
          )
          const startPos = bot.entity.position.offset(0, bot.entity.eyeHeight, 0)
          const rayBlock = bot.world.raycast(startPos, targetPos.clone().subtract(startPos).normalize(), 5)
          if (rayBlock) {
            if (startPos.distanceTo(rayBlock.intersect) < startPos.distanceTo(targetPos)) {
              // Block is closer then the raycasted block
              closerBlocks.push(rayBlock)
              // continue since if distance is ever less, then we did not intersect the block we wanted,
              // meaning that the position of the intersected block is not what we want.
              continue
            }
            const rayPos = rayBlock.position
            if (
              rayPos.x === block.position.x &&
              rayPos.y === block.position.y &&
              rayPos.z === block.position.z
            ) {
              validFaces.push({
                face: rayBlock.face,
                targetPos: rayBlock.intersect
              })
            }
          }
        }

        if (validFaces.length > 0) {
          // Chose closest valid face
          let closest
          let distSqrt = 999
          for (const i in validFaces) {
            const tPos = validFaces[i].targetPos
            const cDist = new Vec3(tPos.x, tPos.y, tPos.z).distanceSquared(
              bot.entity.position.offset(0, bot.entity.eyeHeight, 0)
            )
            if (distSqrt > cDist) {
              closest = validFaces[i]
              distSqrt = cDist
            }
          }
          await aim(closest.targetPos, forceLook)
          setFace(closest.face)
        } else if (closerBlocks.length === 0 && block.shapes.length === 0) {
          // no other blocks were detected and the block has no shapes.
          // The block in question is replaceable (like tall grass) so we can just dig it
          // TODO: do AABB + ray intercept check to this position for digFace.
          await aim(block.position.offset(0.5, 0.5, 0.5), forceLook)
        } else {
          // Block is obstructed return error?
          throw new Error('Block not in view')
        }
      } else {
        await aim(block.position.offset(0.5, 0.5, 0.5), forceLook)
      }
    }

    // In vanilla the client will cancel digging the current block once the other block is at the crosshair.
    // Todo: don't wait until lookAt is at middle of the block, but at the edge of it.
    checkPending(lease)
    if (bot.targetDigBlock) {
      bot.stopDigging()
      // The abort event is synchronous and may start another ordinary dig.
      if (activeDig !== null) throw new Error('Digging replaced during abort')
    }

    checkPending(lease)
    if (lease) {
      lease.phase = 'starting'
      lease.wake = null
      bot.targetDigFace = face
    }

    const task = createTask()
    activeDig = task
    bot._client.write('block_dig', {
      status: 0, // start digging
      location: block.position,
      face: bot.targetDigFace // default face is 1 (top)
    })
    waitTimeout = setTimeout(finishDigging, waitTime)
    bot.targetDigBlock = block
    bot.swingArm()

    swingInterval = setInterval(() => {
      if (activeDig === task) bot.swingArm()
    }, 350)

    function finishDigging () {
      if (activeDig !== task) return
      clearInterval(swingInterval)
      clearTimeout(waitTimeout)
      swingInterval = null
      waitTimeout = null
      if (bot.targetDigBlock) {
        bot._client.write('block_dig', {
          status: 2, // finish digging
          location: bot.targetDigBlock.position,
          face: bot.targetDigFace // always the same as the start face
        })
      }
      bot.targetDigBlock = null
      bot.targetDigFace = null
      bot.lastDigTime = performance.now()
      bot._updateBlockState(block.position, 0)
    }

    const eventName = `blockUpdate:${block.position}`
    bot.on(eventName, onBlockUpdate)

    const currentBlock = block
    const stop = () => {
      if (activeDig !== task || !bot.targetDigBlock) return

      // Replicate the odd vanilla cancellation face value.
      // When the cancellation is because of a new dig request on another block it's the same as the new dig start face. In all other cases it's 0.
      const stoppedBecauseOfNewDigRequest = !currentBlock.position.equals(bot.targetDigBlock.position)
      const cancellationDiggingFace = !stoppedBecauseOfNewDigRequest ? bot.targetDigFace : 0

      bot.removeListener(eventName, onBlockUpdate)
      clearInterval(swingInterval)
      clearTimeout(waitTimeout)
      swingInterval = null
      waitTimeout = null
      bot._client.write('block_dig', {
        status: 1, // cancel digging
        location: bot.targetDigBlock.position,
        face: cancellationDiggingFace
      })
      const block = bot.targetDigBlock
      bot.targetDigBlock = null
      bot.targetDigFace = null
      bot.lastDigTime = performance.now()
      activeDig = null
      bot.stopDigging = noop
      closeDigLease(lease)
      try {
        bot.emit('diggingAborted', block)
      } finally {
        task.cancel(new Error('Digging aborted'))
      }
    }

    function onBlockUpdate (oldBlock, newBlock) {
      // vanilla server never actually interrupt digging, but some server send block update when you start digging
      // so ignore block update if not air
      // All block update listeners receive (null, null) when the world is unloaded. So newBlock can be null.
      if (activeDig !== task || newBlock?.type !== 0) return
      bot.removeListener(eventName, onBlockUpdate)
      clearInterval(swingInterval)
      clearTimeout(waitTimeout)
      swingInterval = null
      waitTimeout = null
      bot.targetDigBlock = null
      bot.targetDigFace = null
      bot.lastDigTime = performance.now()
      activeDig = null
      closeDigLease(lease)
      try {
        bot.emit('diggingCompleted', newBlock)
      } finally {
        task.finish()
      }
    }

    bot.stopDigging = stop
    if (lease) {
      if (lease.phase === 'retired') stop()
      else {
        lease.phase = 'active'
        lease.stop = stop
      }
    }

    await task.promise
  }

  bot.on('death', () => {
    try {
      bot.removeAllListeners('diggingAborted')
      bot.removeAllListeners('diggingCompleted')
      bot.stopDigging()
    } catch (_) {}
  })

  function canDigBlock (block) {
    return (
      block &&
      block.diggable &&
      block.position.offset(0.5, 0.5, 0.5).distanceTo(bot.entity.position.offset(0, 1.65, 0)) <= 5.1
    )
  }

  function digTime (block) {
    let type = null
    let enchantments = []

    // Retrieve currently held item ID and active enchantments from heldItem
    const currentlyHeldItem = bot.heldItem
    if (currentlyHeldItem) {
      type = currentlyHeldItem.type
      enchantments = currentlyHeldItem.enchants
    }

    // Append helmet enchantments (because Aqua Affinity actually affects dig speed)
    const headEquipmentSlot = bot.getEquipmentDestSlot('head')
    const headEquippedItem = bot.inventory.slots[headEquipmentSlot]
    if (headEquippedItem) {
      const helmetEnchantments = headEquippedItem.enchants
      enchantments = enchantments.concat(helmetEnchantments)
    }

    const creative = bot.game.gameMode === 'creative'
    return block.digTime(
      type,
      creative,
      ['water', 'flowing_water'].includes(bot._getBlockAtEyeLevel()?.name),
      !bot.entity.onGround,
      enchantments,
      bot.entity.effects
    )
  }

  bot._getBlockAtEyeLevel = () => bot.entity.position && bot.blockAt(bot.entity.position.offset(0, bot.entity.eyeHeight, 0))
  bot.dig = dig
  bot.stopDigging = noop
  bot.canDigBlock = canDigBlock
  bot.digTime = digTime
  installed.add(bot)
}

function noop (err) {
  if (err) throw err
}
