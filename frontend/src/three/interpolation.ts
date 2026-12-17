import { lerpPose } from '../lib/pose'
import type { Pose, TelemetryFrame } from '../types/generated'

type Poses = Pick<TelemetryFrame, 'pose' | 'expectedPose' | 'odomPose'>

/** Samples all displayed poses at one clock position without extrapolating past data. */
export class InterpolatedFrame {
  private previous: Poses
  private next: Poses
  private at = 0
  private interval = 50

  constructor(dock: Pose) {
    this.previous = this.next = { pose: dock, expectedPose: dock, odomPose: dock }
  }

  accept(frame: Poses, now: number, intervalMs: number, snap: boolean) {
    this.previous = snap ? frame : this.sample(now)
    this.next = frame
    this.at = now
    this.interval = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 50
  }

  sample(now: number) {
    const alpha = Math.min(1, Math.max(0, (now - this.at) / this.interval))
    return {
      alpha,
      pose: lerpPose(this.previous.pose, this.next.pose, alpha),
      expectedPose: lerpPose(this.previous.expectedPose, this.next.expectedPose, alpha),
      odomPose: lerpPose(this.previous.odomPose, this.next.odomPose, alpha),
    }
  }
}
