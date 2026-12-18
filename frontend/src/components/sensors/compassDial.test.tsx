import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'

import { makeFrame, makePose } from '../../test/fixtures'
import { CompassDial } from './CompassDial'
import { DeviationPanel } from './DeviationPanel'
import { formatHeading, waypointBearing } from './sensorMath'

it('formats world yaw as normalized compass degrees and suppresses a zero-length bearing', () => {
  expect(formatHeading(0)).toBe('90°')
  expect(formatHeading(Math.PI / 2)).toBe('0°')
  expect(formatHeading(Math.PI)).toBe('270°')
  expect(formatHeading(-Math.PI / 2)).toBe('180°')
  expect(formatHeading(2 * Math.PI + Math.PI / 2 + 0.001)).toBe('0°')
  expect(formatHeading(undefined)).toBe('—')
  expect(waypointBearing({ x: 0, y: 0 }, { x: 0, y: 0 })).toBeNull()
})

it('shows the three headings and the target arc without retaining a stale target', () => {
  const origin = makePose({ x: 0, y: 0, theta: 0 })
  const view = render(
    <CompassDial
      pose={origin}
      expectedPose={{ ...origin, theta: Math.PI / 2 }}
      odomPose={{ ...origin, theta: -Math.PI / 2 }}
      target={{ x: 0, y: 2, name: 'Dock' }}
    />,
  )
  const dial = screen.getByRole('img', { name: /north is zero degrees/ })
  expect(within(dial).getByText('N')).toBeInTheDocument()
  expect(screen.getByText('90°')).toBeInTheDocument()
  expect(screen.getByText('180°')).toBeInTheDocument()
  expect(screen.getAllByText('0°')).toHaveLength(2)
  expect(
    Array.from(dial.querySelectorAll('line[data-series]'), (needle) =>
      needle.getAttribute('data-series'),
    ),
  ).toEqual(['observed', 'expected', 'odometry'])
  expect(dial.querySelector('.compass-dial__bearing')).not.toBeNull()

  view.rerender(<CompassDial pose={null} expectedPose={null} odomPose={null} target={null} />)
  expect(dial.querySelector('.compass-dial__bearing')).toBeNull()
  expect(dial.querySelectorAll('line[data-series]')).toHaveLength(0)
  expect(screen.getAllByText('—')).toHaveLength(4)
})

it('keeps the compass rose fixed and displays a two-ended heading needle separately from the waypoint', () => {
  const east = makePose({ x: 0, y: 0, theta: 0 })
  const target = { x: 0, y: 2, name: 'Dock' }
  const view = render(
    <CompassDial compact pose={east} expectedPose={east} odomPose={east} target={target} />,
  )
  const dial = screen.getByRole('img', { name: /north is zero degrees/ })
  for (const cardinal of ['N', 'E', 'S', 'W']) {
    expect(within(dial).getByText(cardinal)).toBeInTheDocument()
  }
  const bezel = dial.querySelector('.compass-dial__bezel')
  const rose = dial.querySelector('.compass-dial__rose')
  expect(bezel).toHaveAttribute('r', '57')
  expect(rose).not.toHaveAttribute('transform')
  expect(dial.querySelectorAll('.compass-dial__tick')).toHaveLength(24)
  expect(dial.querySelectorAll('.compass-dial__tick[data-cardinal]')).toHaveLength(4)
  const needle = dial.querySelector('.compass-dial__heading-needle')
  expect(needle).toHaveAttribute('transform', 'rotate(90 60 60)')
  expect(needle?.querySelector('.compass-dial__needle-tip')).toBeInTheDocument()
  expect(needle?.querySelector('.compass-dial__needle-tail')).toBeInTheDocument()
  expect(dial.querySelector('.compass-dial__target-marker')).toHaveAttribute(
    'transform',
    'translate(60 19)',
  )
  expect(dial.querySelectorAll('.compass-dial__needle')).toHaveLength(0)

  view.rerender(
    <CompassDial
      compact
      pose={{ ...east, theta: Math.PI / 2 }}
      expectedPose={null}
      odomPose={null}
      target={target}
    />,
  )
  expect(needle).toHaveAttribute('transform', 'rotate(0 60 60)')
  expect(dial.querySelector('.compass-dial__target-marker')).toBeInTheDocument()

  view.rerender(
    <CompassDial compact pose={null} expectedPose={null} odomPose={null} target={target} />,
  )
  expect(dial.querySelector('.compass-dial__heading-needle')).toBeNull()
  expect(dial.querySelector('.compass-dial__target-marker')).toBeNull()
  expect(bezel).toBeInTheDocument()
  expect(rose).toBeInTheDocument()
  expect(within(dial).getByText('N')).toBeInTheDocument()
})

it('uses one supplied frame for all poses and labels elevated deviation without relying on colour', () => {
  const view = render(<DeviationPanel frame={null} />)
  expect(screen.getAllByText('No reading')).toHaveLength(3)
  expect(screen.queryByText('0.00 m')).not.toBeInTheDocument()

  view.rerender(
    <DeviationPanel
      frame={makeFrame(35, {
        pose: makePose({ x: 1.25, y: -0.2, theta: 0 }),
        expectedPose: makePose({ x: 1.1, y: -0.2, theta: Math.PI / 2 }),
        odomPose: makePose({ x: 1.52, y: -0.2, theta: -Math.PI / 2 }),
        error: { positionM: 0.15, headingRad: Math.PI / 180, odomDriftM: 0.27 },
      })}
    />,
  )
  const table = screen.getByRole('table', { name: 'Pose comparison' })
  for (const value of ['1.25 m', '1.10 m', '1.52 m', '90°', '0°', '180°']) {
    expect(within(table).getByText(value)).toBeInTheDocument()
  }
  expect(screen.getByText('0.150 m')).toBeInTheDocument()
  expect(screen.getByText('1.0 °')).toBeInTheDocument()
  expect(screen.getByText('0.270 m')).toBeInTheDocument()
  expect(screen.getAllByText('Above nominal')).toHaveLength(2)
  expect(screen.getByText('Nominal band')).toBeInTheDocument()
})
