import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { makeEvent, makeFrame, makeWorld, TEST_RUN_ID } from '../../test/fixtures'
import { EventFeed } from './EventFeed'
import { TelemetryHud } from './TelemetryHud'
import { headingDegrees } from './missionModel'

it('formats real units including precision, docking label, and invalid ranges', () => {
  const frame = makeFrame(1)
  const world = makeWorld()
  world.waypoints = [{ index: 8, name: 'Finish dock', kind: 'dock', x: 0, y: 0 }]
  frame.pose.theta = Math.PI / 2
  frame.pose.x = -0.001
  frame.targetWaypoint = 8
  frame.sensors.battery.socPct = 87.26
  frame.sensors.lidar = { valid: false, frontRangeM: 0.3, minRangeM: 0.1, drops: 7, rangesM: [] }
  const view = render(<TelemetryHud frame={frame} world={world} />)
  const motion = screen.getByRole('region', { name: 'Position and motion' })
  expect(motion).toHaveTextContent('Heading0 \u00b0')
  expect(motion).toHaveTextContent('Observed X0.00 m')
  expect(motion).toHaveTextContent('Finish dock')
  const battery = screen.getByRole('region', { name: 'Battery and thermal' })
  expect(battery).toHaveTextContent('87.3 %')
  expect(
    screen.getByRole('img', { name: 'Heading compass, north is zero degrees' }),
  ).toBeInTheDocument()
  expect(screen.getByRole('table', { name: 'Pose comparison' })).toHaveTextContent('Odometry')
  const plot = screen.getByRole('img', { name: 'LiDAR polar scan: NO SCAN' })
  const lidar = plot.closest('figure')!
  expect(lidar).not.toHaveTextContent('0.30')
  expect(lidar).not.toHaveTextContent('0.10')
  expect(lidar).toHaveTextContent('Scan drops7')
  view.rerender(<TelemetryHud frame={null} world={world} />)
  expect(screen.getByText('No telemetry for this view yet.')).toBeInTheDocument()
})

it('filters mixed sources, orders ties, and only makes replay events seekable', () => {
  const events = [
    makeEvent({ t: 4, eventSeq: 4, severity: 'critical', message: 'Stop for safety' }),
    makeEvent({ t: 2, eventSeq: 3, severity: 'warning', message: 'Obstacle detected' }),
    makeEvent({ t: 1, eventSeq: 1, message: 'Run started' }),
    makeEvent({ t: 2, eventSeq: 2, message: 'Rover turning' }),
    makeEvent({ runId: 'elsewhere', t: 0, message: 'Wrong run' }),
  ]
  const seek = vi.fn()
  const { rerender } = render(
    <EventFeed runId={TEST_RUN_ID} events={events} mode="live" onSelectEvent={seek} />,
  )
  const list = screen.getByRole('list', { name: 'Mission events' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows.map((row) => row.lastElementChild?.lastElementChild?.textContent)).toEqual([
    'Run started',
    'Rover turning',
    'Obstacle detected',
    'Stop for safety',
  ])
  expect(rows[2]).toHaveTextContent('Warning')
  expect(rows[3]).toHaveTextContent('Critical')
  expect(within(list).queryByRole('button')).not.toBeInTheDocument()
  rerender(
    <EventFeed
      runId={TEST_RUN_ID}
      events={events}
      mode="replay"
      onSelectEvent={seek}
      playheadS={2}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: /Obstacle detected/u }))
  expect(seek).toHaveBeenCalledExactlyOnceWith(events[1])
  expect(rows[2]).toHaveAttribute('data-reached', 'true')
  expect(rows[3]).not.toHaveAttribute('data-reached')
})

it('uses clockwise navigation bearings and wraps north without displaying 360 degrees', () => {
  expect([Math.PI / 2, 0, -Math.PI / 2, Math.PI, Math.PI / 2 + 0.001].map(headingDegrees)).toEqual([
    0, 90, 180, 270, 0,
  ])
})
