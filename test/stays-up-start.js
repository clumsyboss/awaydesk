const print = console.log
let done = false
console.log = (...a) => {
  print(...a)
  if (done || !/^Awaydesk is running\./.test(String(a[0]))) return
  done = true
  setTimeout(() => { Promise.reject(new TypeError('made by the test')) }, 50)
}
