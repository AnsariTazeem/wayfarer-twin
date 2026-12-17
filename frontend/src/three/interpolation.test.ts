import { expect, it } from 'vitest'
import { InterpolatedFrame } from './interpolation'

const pose = (x: number, theta = 0) => ({ x, y: -x, theta })
const frame = (n: number, theta = 0) => ({
  pose: pose(n, theta),
  expectedPose: pose(n * 2, theta),
  odomPose: pose(n * 3, theta),
})

it('uses one clamped clock and shortest-angle heading for truth, reference and odometry', () => {
  const motion = new InterpolatedFrame(pose(0))
  motion.accept(frame(0, 3.1), 1000, 50, true)
  motion.accept(frame(2, -3.1), 1050, 12.5, false)
  const mid = motion.sample(1056.25)
  expect([mid.alpha, mid.pose.x, mid.expectedPose.x, mid.odomPose.x]).toEqual([0.5, 1, 2, 3])
  expect(Math.abs(mid.odomPose.theta)).toBeCloseTo(Math.PI)
  expect(motion.sample(50_000).pose.x).toBe(2)
  expect(motion.sample(1000).pose.x).toBe(0)
})

it('retargets from the displayed position and snaps all poses on a backward seek', () => {
  const motion = new InterpolatedFrame(pose(0))
  motion.accept(frame(4), 0, 50, false)
  motion.accept(frame(8), 25, 50, false)
  expect(motion.sample(25).pose.x).toBe(2)
  motion.accept(frame(-1), 30, 50, true)
  expect(motion.sample(30)).toEqual({ alpha: 0, ...frame(-1) })
})
