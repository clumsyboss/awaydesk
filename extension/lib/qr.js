const { encode } = require('./vendor/uqr.cjs')

function make(text) {
  const { data, size } = encode(String(text), { ecc: 'M', border: 0 })
  return { size, rows: data.map((row) => row.map((d) => (d ? '1' : '0')).join('')) }
}

module.exports = { make }
