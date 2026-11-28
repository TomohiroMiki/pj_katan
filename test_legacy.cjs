const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const calculations = script.slice(0, script.indexOf('    function lineColor'));
const document = { querySelector: () => ({}) };
const result = vm.runInNewContext(calculations + `
  const player = { buildings: [
    { type: '開拓地', port: '一般港(3:1)', tiles: [{ number: '6', resource: '材木' }] },
    { type: '都市', port: '一般港(3:1)', tiles: [
      { number: '8', resource: '材木' }, { number: '2', resource: '石' }, blankTile()
    ] }
  ] };
  JSON.stringify([totalsFor(player), ownedPorts(player), players.length]);
`, { document });
assert.deepEqual(JSON.parse(result), [
  { 材木: 15, れんが: 0, 小麦: 0, 羊: 0, 石: 2 }, ['一般港(3:1)'], 6,
]);
console.log('既存の資源期待値・都市の倍率・港集計・人数を確認しました。');
