const w = require('./world')
const os = require('os')
const path = require('path')
const fixture = require('./fixture')
const { check } = w

function main() {
  const mine = fixture.copyTag()
  const other = fixture.copyTag(path.join(os.tmpdir(), 'another working copy'))
  check('two working copies get different marks; the same folder in another case or with a trailing slash the same', mine !== other && /^[0-9a-f]{8}$/.test(mine) &&
    fixture.copyTag(path.join(__dirname, '..', '..')) === mine && fixture.copyTag(path.join(__dirname, '..', '..').toUpperCase() + path.sep) === mine)

  const now = 'awaydesk-fixture-' + mine + '-aaaaaaaaaaaa'
  const oldMine = 'awaydesk-fixture-' + mine + '-bbbbbbbbbbbb'
  const otherNow = 'awaydesk-fixture-' + other + '-aaaaaaaaaaaa'
  const otherOld = 'awaydesk-fixture-' + other + '-cccccccccccc'
  const older = 'awaydesk-fixture-dddddddddddd'
  const names = [now, oldMine, otherNow, otherOld, older, now + '.123.tmp', 'awaydesk-test-xyz', 'something else']
  const gone = fixture.stale(names, path.join(os.tmpdir(), now))
  check('only this copy\'s bundle of an earlier Hub goes', JSON.stringify(gone) === JSON.stringify([oldMine]), JSON.stringify(gone))
  check('another copy\'s bundles stay, its current and its older one alike', !gone.includes(otherNow) && !gone.includes(otherOld))
  check('the bundle in use, a bundle being made and a bundle without a mark stay', !gone.includes(now) && !gone.includes(now + '.123.tmp') && !gone.includes(older))
  check('the other copy, on its own run, would remove only its own older bundle', JSON.stringify(fixture.stale(names, path.join(os.tmpdir(), otherNow), other)) === JSON.stringify([otherOld]))
  check('the bundle this run uses carries this copy\'s mark', path.basename(w.BUNDLE).startsWith('awaydesk-fixture-' + mine + '-'), w.BUNDLE)
  w.done()
}

main()
