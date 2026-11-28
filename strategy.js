(() => {
  const ui = document.querySelector('#strategy');
  const get = id => ui.querySelector('#ai-' + id);
  const keys = ['wood', 'brick', 'grain', 'wool', 'ore'];
  const names = { wood: '材木', brick: 'れんが', grain: '小麦', wool: '羊', ore: '石',
    desert: '砂漠', any: '一般港', red: '赤', blue: '青', white: '白', orange: 'オレンジ',
    brown: '茶', green: '緑', purple: '紫', settlement: '開拓地', city: '都市化',
    road: '街道', development: '発展カード購入', save: '資源温存', robber: '盗賊移動',
    discard: '捨て札の処理', knight: '騎士', road_building: '街道建設', year_of_plenty: '発見',
    monopoly: '独占', victory_point: '勝利点' };
  const colors = ['red', 'blue', 'white', 'orange', 'brown', 'green', 'purple'];
  const cards = ['knight', 'road_building', 'year_of_plenty', 'monopoly', 'victory_point'];
  const palette = { wood: '#b4d4ae', brick: '#e9b19e', grain: '#f5df96', wool: '#d5e5a1',
    ore: '#c8cdd6', desert: '#e6ceaa', brown: '#965a36' };
  const modes = {
    tiles: { position: 'id', fields: ['resource', 'number'] },
    buildings: { position: 'vertex', fields: ['owner', 'kind'] },
    roads: { position: 'edge', fields: ['owner'] },
    ports: { position: 'edge', fields: ['resource'] },
    robber: { position: 'id', fields: [] },
  };
  let graph, board, players = [], busy = false, selected;
  let hits = [];
  const canvas = get('map');
  const ctx = canvas.getContext('2d');

  function append(parent, tag, value) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    parent.append(element);
    return element;
  }

  function options(select, choices, value) {
    select.replaceChildren(...choices.map(([id, name]) => new Option(name, id)));
    select.value = value ?? '';
  }

  function labeled(parent, title, tag) {
    const label = append(parent, 'label', title);
    return append(label, tag);
  }

  function number(parent, title, value, nullable = false) {
    const input = labeled(parent, title, 'input');
    Object.assign(input, { type: 'number', min: 0, max: 100, step: 1,
      value: value ?? '', required: !nullable, inputMode: 'numeric' });
    return input;
  }

  function counters(parent, ids, initial) {
    return Object.fromEntries(ids.map(id => [id, number(parent, names[id], initial, initial === null)]));
  }

  function values(inputs, includeBlank) {
    return Object.fromEntries(Object.entries(inputs)
      .filter(([, input]) => includeBlank || input.value !== '')
      .map(([id, input]) => [id, input.value === '' ? null : input.valueAsNumber]));
  }

  const resources = counters(get('resources'), keys, 0);
  const development = counters(get('development'), cards, 0);
  const bank = counters(get('bank'), keys, null);
  const discard = counters(get('discard'), keys, null);

  function invalidate() {
    get('confirmed').checked = false;
    get('results').replaceChildren();
  }

  function renderPlayers(count) {
    const group = get('players');
    const previous = players;
    group.replaceChildren();
    players = Array.from({ length: count }, (_, i) => {
      const row = append(group, 'div');
      const color = labeled(row, 'プレイヤー ' + (i + 1), 'select');
      options(color, colors.map(id => [id, names[id]]), previous[i]?.color.value ?? colors[i]);
      return { color, points: number(row, '公開勝利点', previous[i]?.points.value ?? 0),
        hand_count: number(row, '資源手札枚数', previous[i]?.hand_count.value ?? 0, true) };
    });
    playerChoices();
  }

  function playerChoices() {
    const choices = players.map(({ color }) => [color.value, names[color.value]]);
    for (const id of ['me', 'turn']) {
      const input = get(id);
      options(input, choices, choices.some(([value]) => value === input.value) ? input.value : choices[0][0]);
    }
    for (const player of players) {
      player.hand_count.disabled = player.color.value === get('me').value;
      player.hand_count.required = !player.hand_count.disabled;
    }
  }

  async function request(path, body) {
    const token = get('token').value.trim();
    if (!token) throw Error('利用トークンを入力してください。');
    const headers = { Authorization: 'Bearer ' + token };
    const config = { headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      Object.assign(config, { method: 'POST', body: JSON.stringify(body) });
    }
    const response = await fetch('./api/' + path, config);
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw Error('FastAPIで起動したアプリを開いてください。');
    }
    const data = await response.json();
    if (!response.ok) {
      throw Error(Array.isArray(data.detail)
        ? data.detail.map(error => error.loc.join('.') + ' ' + error.msg).join(' / ')
        : data.detail || '処理に失敗しました。');
    }
    return data;
  }

  async function run(message, task) {
    if (busy) return;
    busy = true;
    for (const id of ['start', 'recognize', 'analyze']) get(id).disabled = true;
    get('status').textContent = message;
    try {
      get('status').textContent = await task();
    } catch (error) {
      get('status').textContent = error.message || '通信エラーが発生しました。';
    } finally {
      busy = false;
      for (const id of ['start', 'recognize', 'analyze']) get(id).disabled = false;
    }
  }

  function size() {
    return Number(get('count').value) > 4 ? 30 : 19;
  }

  function blank(layout, count) {
    return { size: count, tiles: Object.keys(layout.tiles).map(id => ({ id, resource: null, number: null })),
      buildings: [], roads: [], ports: [], robber: null };
  }

  function loadBoard(layout, result, count) {
    graph = layout;
    board = blank(layout, count);
    const warnings = [...(result?.uncertainties ?? [])];
    if (result) {
      for (const key of ['tiles', 'buildings', 'roads', 'ports']) {
        const position = modes[key].position;
        const ids = positions(key);
        const seen = new Set();
        for (const entry of result.board[key]) {
          const id = entry[position];
          if (!ids.includes(id) || seen.has(id)) {
            warnings.push(id + ' の読み取り位置を確認してください。');
            continue;
          }
          seen.add(id);
          if (key === 'tiles') Object.assign(board.tiles.find(tile => tile.id === id), entry);
          else board[key].push(entry);
        }
      }
      board.robber = layout.tiles[result.board.robber] ? result.board.robber : null;
    }
    get('warnings').replaceChildren();
    for (const warning of warnings) append(get('warnings'), 'li', warning);
    get('editor').hidden = false;
    invalidate();
    renderPositions();
  }

  function positions(mode) {
    if (mode === 'buildings') return Object.keys(graph.vertices);
    if (mode === 'roads') return Object.keys(graph.edges);
    if (mode === 'ports') return graph.coast;
    return Object.keys(graph.tiles);
  }

  function renderPositions(preferred = '') {
    const mode = get('mode').value;
    const ids = positions(mode);
    options(get('position'), ids.map(id => [id, id]), ids.includes(preferred) ? preferred : ids[0]);
    renderEditor();
  }

  function entryAt(mode, id) {
    return board[mode].find(entry => entry[modes[mode].position] === id);
  }

  function renderEditor() {
    if (!board) return;
    const mode = get('mode').value;
    const id = get('position').value;
    const fields = get('fields');
    fields.replaceChildren();
    const toggle = get('remove');
    toggle.hidden = mode === 'tiles';
    toggle.textContent = 'この位置を空にする';
    const addButton = get('apply');
    addButton.textContent = mode === 'robber' ? '盗賊をこの位置に置く' : 'この位置に保存';
    const entry = mode === 'robber' ? null : entryAt(mode, id);
    get('placement').textContent = mode === 'robber'
      ? '現在の盗賊位置　' + (board.robber ?? '未確認')
      : mode === 'tiles' ? '確認済みタイル　' + board.tiles.filter(tile => tile.resource === 'desert'
        || (tile.resource && tile.number)).length + ' / ' + board.size
        : entry ? 'この位置に登録済み' : 'この位置は未登録';
    if (mode !== 'robber') {
      for (const field of modes[mode].fields) {
        const labels = { resource: '種類', number: '出目', owner: '所有者', kind: '建物' };
        const choices = {
          resource: [...keys, mode === 'ports' ? 'any' : 'desert'],
          number: [2, 3, 4, 5, 6, 8, 9, 10, 11, 12],
          owner: colors, kind: ['settlement', 'city'],
        };
        const input = labeled(fields, labels[field], 'select');
        input.dataset.field = field;
        options(input, [['', '未確認'], ...choices[field].map(value =>
          [value, field === 'kind' && value === 'city' ? '都市' : names[value] || value])], entry?.[field]);
      }
    }
    draw();
  }

  function edit(remove) {
    const mode = get('mode').value;
    const id = get('position').value;
    if (mode === 'robber') board.robber = remove ? null : id;
    else {
      const current = entryAt(mode, id);
      if (remove && current) board[mode].splice(board[mode].indexOf(current), 1);
      if (!remove) {
        const entry = { [modes[mode].position]: id };
        for (const input of get('fields').querySelectorAll('select')) {
          const field = input.dataset.field;
          entry[field] = input.value === '' ? null : field === 'number' ? Number(input.value) : input.value;
        }
        if (mode === 'tiles' && entry.resource === 'desert') entry.number = null;
        if (current) Object.assign(current, entry);
        else board[mode].push(entry);
      }
    }
    invalidate();
    renderEditor();
  }

  function draw() {
    const mode = get('mode').value;
    const active = get('position').value;
    const vertices = Object.values(graph.vertices);
    const maxX = Math.max(...vertices.map(p => Math.abs(p[0])));
    const maxY = Math.max(...vertices.map(p => p[1]));
    const point = ([x, y]) => [320 + x * (265 / maxX), 43 + y * (430 / (maxY + 2))];
    function line(a, b, color, width) {
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    function dot(x, y, color, radius, border = '#243a32') {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = border;
      ctx.stroke();
    }
    function label(text, x, y) {
      ctx.fillStyle = '#243a32';
      ctx.font = '600 16px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(text, x, y);
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const edges = {};
    for (const [id, ends] of Object.entries(graph.edges)) {
      edges[id] = ends.map(end => point(graph.vertices[end]));
    }
    for (const tile of board.tiles) {
      const shape = graph.tiles[tile.id];
      const [first, ...rest] = shape.vertices.map(id => point(graph.vertices[id]));
      ctx.beginPath();
      ctx.moveTo(...first);
      for (const vertex of rest) ctx.lineTo(...vertex);
      ctx.closePath();
      ctx.fillStyle = palette[tile.resource] || '#f5f5f0';
      ctx.fill();
      ctx.lineWidth = ['tiles', 'robber'].includes(mode) && tile.id === active ? 4 : 1;
      ctx.strokeStyle = tile.id === active ? '#243a32' : '#8da490';
      ctx.stroke();
      const [x, y] = point(shape.center);
      label(tile.id + (tile.number ? ' · ' + tile.number : ''), x, y + 6);
      if (tile.id === board.robber) dot(x, y - 16, '#243a32', 6);
    }
    for (const port of board.ports) {
      const [a, b] = edges[port.edge];
      line(a, b, '#2e8b9a', 10);
    }
    for (const road of board.roads) {
      const [a, b] = edges[road.edge];
      line(a, b, '#243a32', 9);
      line(a, b, palette[road.owner] || road.owner || '#aaa', 5);
    }
    for (const building of board.buildings) {
      dot(...point(graph.vertices[building.vertex]), palette[building.owner] || building.owner || '#aaa',
        building.kind === 'city' ? 11 : 8);
    }
    hits = positions(mode).map(id => {
      if (mode === 'buildings') return [id, point(graph.vertices[id])];
      if (mode === 'tiles' || mode === 'robber') return [id, point(graph.tiles[id].center)];
      const [[ax, ay], [bx, by]] = edges[id];
      return [id, [(ax + bx) / 2, (ay + by) / 2]];
    });
    if (['buildings', 'roads', 'ports'].includes(mode)) {
      for (const [id, [x, y]] of hits) {
        dot(x, y, id === active ? '#f4a448' : '#fff', id === active ? 6 : 3);
        if (id === active) label(id, x + 13, y - 12);
      }
    }
  }

  canvas.addEventListener('click', event => {
    if (!hits.length) return;
    const box = canvas.getBoundingClientRect();
    const x = (event.clientX - box.left) * canvas.width / box.width;
    const y = (event.clientY - box.top) * canvas.height / box.height;
    const distance = ([, [px, py]]) => Math.hypot(x - px, y - py);
    const nearest = hits.reduce((a, b) => distance(a) <= distance(b) ? a : b);
    if (distance(nearest) < 38) {
      get('position').value = nearest[0];
      renderEditor();
    }
  });

  function state() {
    const form = get('form');
    if (!form.reportValidity()) return;
    if (!board || !get('confirmed').checked) throw Error('盤面を確認し、確認欄にチェックを入れてください。');
    const own = values(resources, false);
    const me = get('me').value;
    return { board, confirmed: true, me, turn: get('turn').value,
      players: players.map(({ color, points, hand_count }) => ({ color: color.value,
        points: points.valueAsNumber, hand_count: color.value === me
          ? Object.values(own).reduce((a, b) => a + b, 0) : hand_count.valueAsNumber })),
      resources: own, development: values(development, false), playable_knight: get('knight').checked,
      deck_remaining: get('deck').value === '' ? null : get('deck').valueAsNumber,
      bank: values(bank, true), discard: values(discard, false) };
  }

  function listCards(amounts) {
    if (!amounts) return '捨て札の内訳を入力すると表示できます';
    return keys.map(key => names[key] + ' ' + amounts[key]).join(' ／ ');
  }

  function actionLabel(action) {
    if (action.kind === 'trade') {
      return names[action.give] + ' ' + action.rate + '枚を ' + names[action.receive] + ' 1枚と交換';
    }
    let title = names[action.kind];
    if (action.target) title += ' ' + action.target;
    if (action.via === 'knight') title += '（騎士）';
    if (action.victim) title += ' ／ 対象 ' + names[action.victim];
    return title;
  }

  function display(data) {
    const results = get('results');
    results.replaceChildren();
    append(results, 'h3', '1回あたりの資源獲得期待値');
    for (const [color, cards] of Object.entries(data.expected)) {
      const formatted = Object.fromEntries(keys.map(key => [key, cards[key].toFixed(3)]));
      append(results, 'p', names[color] + '　' + listCards(formatted));
    }
    for (const scenario of data.scenarios) {
      const block = append(results, 'details');
      append(block, 'summary', '出目 ' + scenario.roll + ' ・ ' + scenario.ways + '/36（'
        + (scenario.probability * 100).toFixed(1) + '%）');
      for (const [color, cards] of Object.entries(scenario.gains)) {
        append(block, 'p', names[color] + 'の獲得　' + listCards(cards));
      }
      if (scenario.discard_count) append(block, 'p', '自分の捨て札　' + scenario.discard_count + '枚');
      append(block, 'p', '自分の資源　' + listCards(scenario.hand));
      for (const [index, choice] of [scenario.advice.recommended, ...scenario.advice.alternatives].entries()) {
        const action = scenario.actions.find(candidate => candidate.id === choice.id);
        const group = append(block, 'p');
        append(group, 'strong', (index ? '代替案　' : '推奨　') + actionLabel(action));
        group.append(document.createElement('br'), document.createTextNode(choice.reason));
      }
      const all = append(block, 'details');
      append(all, 'summary', '合法手の一覧（' + scenario.actions.length + '件）');
      const list = append(all, 'ul');
      for (const action of scenario.actions) append(list, 'li', actionLabel(action));
    }
  }

  renderPlayers(3);
  get('count').addEventListener('change', () => {
    renderPlayers(Number(get('count').value));
    invalidate();
    if (board && board.size !== size()) {
      board = null;
      get('editor').hidden = true;
    }
  });
  let photoUrl;
  get('photo').addEventListener('change', () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    const photo = get('photo').files[0];
    get('preview').hidden = !photo;
    if (photo) {
      photoUrl = URL.createObjectURL(photo);
      get('photo-img').src = photoUrl;
    } else {
      get('photo-img').removeAttribute('src');
    }
  });
  get('players').addEventListener('change', playerChoices);
  get('me').addEventListener('change', playerChoices);
  get('mode').addEventListener('change', () => renderPositions());
  get('position').addEventListener('change', renderEditor);
  get('apply').addEventListener('click', () => edit(false));
  get('remove').addEventListener('click', () => edit(true));
  get('form').addEventListener('change', () => get('results').replaceChildren());
  get('start').addEventListener('click', () => run('盤面を準備中…', async () => {
    const count = size();
    const layout = await request('layout/' + count);
    if (count !== size()) return '人数が変わりました。もう一度実行してください。';
    loadBoard(layout, null, count);
    return '盤面を入力してください。';
  }));
  get('recognize').addEventListener('click', () => run('写真を認識中…', async () => {
    const photo = get('photo').files[0];
    if (!photo) throw Error('盤面写真を選択してください。');
    if (photo.size > 5 * 1024 * 1024) throw Error('画像は5 MB以下にしてください。');
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(Error('画像を読み取れませんでした。'));
      reader.readAsDataURL(photo);
    });
    const count = size();
    const [layout, result] = await Promise.all([
      request('layout/' + count), request('recognize', { size: count, image: encoded }),
    ]);
    if (count !== size()) return '人数が変わりました。もう一度実行してください。';
    loadBoard(layout, result, count);
    return '写真と盤面を比較し、表示された駒・港・盗賊と空き位置を確認してください。';
  }));
  get('form').addEventListener('submit', event => {
    event.preventDefault();
    run('出目別の戦略を分析中…', async () => {
      const game = state();
      if (!game) return '入力内容を確認してください。';
      get('results').replaceChildren();
      const data = await request('analyze', game);
      if (!board || !get('confirmed').checked || JSON.stringify(state()) !== JSON.stringify(game)) {
        return '入力が変わりました。もう一度分析してください。';
      }
      display(data);
      return '2〜12の分析結果を表示しました。';
    });
  });
})();
