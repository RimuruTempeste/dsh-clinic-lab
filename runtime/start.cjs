'use strict'
const paths = require('./paths.cjs')
if (!paths.ready()) require('./setup.cjs')
const child = require('node:child_process').spawn(paths.electron, [paths.entry], {
  env: paths.env(),
  stdio: 'inherit',
})
child.on('exit', (code) => (process.exitCode = code || 0))
