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
  const poses = screen.getByRole('table', { name: 'Pose comparison' })
  expect(within(poses).getByRole('row', { name: /^Heading/ })).toHaveTextContent('0°')
  expect(within(poses).getByRole('row', { name: /^X / })).toHaveTextContent('0.00')
  const route = within(screen.getByRole('region', { name: 'Heading and route' }))
  expect(route.getByText('Finish dock')).toBeVisible()
  expect(route.getByText('Heading').parentElement).toHaveTextContent('Heading0°')
  expect(route.getByText('Bearing').parentElement).toHaveTextContent('Bearing0°')
  expect(route.getByRole('img', { name: 'Heading compass, north is zero degrees' })).toBeVisible()
  expect(screen.getByRole('table', { name: 'Position and motion' })).toHaveTextContent('Command')
  expect(screen.getByRole('region', { name: 'Battery and thermal' })).toHaveTextContent('87.3 %')
  const lidar = screen.getByRole('region', { name: 'LiDAR readings' })
  expect(lidar).toHaveTextContent('NO SCAN')
  expect(lidar).not.toHaveTextContent('0.30')
  expect(lidar).not.toHaveTextContent('0.10')
  expect(lidar).toHaveTextContent('Drops7')
  view.rerender(<TelemetryHud frame={null} world={world} />)
  expect(screen.getByText('Awaiting telemetry')).toBeVisible()
  expect(lidar).toHaveTextContent('Awaiting scan')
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
