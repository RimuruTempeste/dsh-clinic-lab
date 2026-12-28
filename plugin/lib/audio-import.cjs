'use strict'
// Node 入口：与浏览器共用 plugin/panel/audio-import.js 的同一份纯函数实现。
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const sourceFile = path.join(__dirname, '..', 'panel', 'audio-import.js')
const source = fs.readFileSync(sourceFile, 'utf8')
const sandbox = { module: { exports: {} }, exports: {} }
sandbox.globalThis = sandbox
vm.runInNewContext(source, sandbox, { filename: sourceFile })
module.exports = sandbox.module.exports