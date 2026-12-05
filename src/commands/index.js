'use strict';
const createUmumCommands = require('./umum');
const grup = require('./grup');
const hiburan = require('./hiburan');
const owner = require('./owner');

const commands = {};
Object.assign(
  commands,
  createUmumCommands(() => commands),
  grup,
  hiburan,
  owner
);

module.exports = { commands };
