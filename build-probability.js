/* 次の自分の手番までの資源充足確率。外部ライブラリ不要。 */
(function(){
  const names=['材木','れんが','小麦','羊','石'];
  const actions=[['街道',[1,1,0,0,0]],['船',[1,0,0,1,0]],['開拓地',[1,1,1,1,0]],['都市',[0,0,2,0,3]],['発展カード',[0,0,1,1,1]]];
  const cap=[1,1,2,1,3];
  function distribution(buildings,rolls,hand){
    const gains=Array.from({length:13},()=>Array(5).fill(0));
    for(const b of buildings) for(const t of b.tiles){
      const n=Number(t.number), i=names.indexOf(t.resource);
      if(n>=2&&n<=12&&n!==7&&i>=0) gains[n][i]+=b.type==='都市'?2:1;
    }
    // 各資源を最大必要枚数で打ち切っても充足判定は変わらない。
    let states=new Map([[hand.map((v,i)=>Math.min(v,cap[i])).join(','),1]]);
    for(let r=0;r<rolls;r++){
      const next=new Map();
      for(const [key,count] of states){
        const h=key.split(',').map(Number);
        for(let n=2;n<=12;n++){
          const k=h.map((v,i)=>Math.min(cap[i],v+gains[n][i])).join(',');
          next.set(k,(next.get(k)||0)+count*Math.min(n-1,13-n));
        }
      }
      states=next;
    }
    const denominator=36**rolls;
    const probabilities=actions.map(([label,cost])=>{
      let success=0;
      for(const [k,count] of states) if(k.split(',').map(Number).every((v,i)=>v>=cost[i])) success+=count;
      return success/denominator;
    });
    const expected=names.map((_,i)=>gains.reduce((sum,g,n)=>sum+(n>=2?g[i]*Math.min(n-1,13-n):0),0)*rolls/36);
    return {probabilities,expected,mass:[...states.values()].reduce((a,b)=>a+b,0)/denominator};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={distribution,actions};return;}
  const section=document.createElement('section');
  section.className='card'; section.id='build-probability';
  section.innerHTML='<h2>次の自分のターンまでの行動可能確率</h2><p class="muted" id="bp-rolls"></p><p class="muted">各行動を単独で行うための資源が揃う確率です。7は生産なし。盗賊・捨て札・交換・在庫不足・建設場所や駒の制約は考慮しません。船は航海者版の建設費です。</p><label>分析するプレイヤー <select id="bp-player"></select></label><p>現在の手札（枚）</p><div id="bp-hand" style="display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px"></div><div id="bp-results" aria-live="polite"></div>';
  document.querySelector('#chart-title').closest('section').after(section);
  const select=section.querySelector('#bp-player'), handBox=section.querySelector('#bp-hand');
  const hands=players.map(()=>Array(5).fill(0));
  names.forEach((name,i)=>{
    const label=document.createElement('label');label.textContent=name;
    const input=document.createElement('input');input.type='number';input.min='0';input.max='99';input.step='1';input.value='0';input.inputMode='numeric';input.style.cssText='width:100%;min-height:44px;font:inherit';input.dataset.index=i;
    label.append(input);handBox.append(label);
  });
  function update(){
    const old=Number(select.value)||0;
    if(select.options.length!==playerCount){
      select.replaceChildren(...players.slice(0,playerCount).map((p,i)=>new Option(p.name,String(i))));
      select.value=String(Math.min(old,playerCount-1));
    }
    const idx=Number(select.value)||0;
    const result=distribution(players[idx].buildings,playerCount,hands[idx]);
    section.querySelector('#bp-rolls').textContent=playerCount+'人対戦：サイコロを'+playerCount+'回振る（次の自分の出目を含む）';
    const pct=p=>(100*p).toFixed(2)+'%';
    section.querySelector('#bp-results').innerHTML='<p class="muted">新規獲得期待値：'+names.map((n,i)=>n+' '+result.expected[i].toFixed(2)).join(' ／ ')+' 枚</p><table><thead><tr><th>行動</th><th>必要資源が揃う確率</th></tr></thead><tbody>'+actions.map(([n,c],i)=>'<tr><td>'+n+'<div class="muted">'+names.map((s,j)=>c[j]?s+c[j]:'').filter(Boolean).join('・')+'</div></td><td><strong>'+pct(result.probabilities[i])+'</strong><div style="height:8px;background:#e5e9e2;border-radius:4px"><div style="height:8px;background:#418b55;border-radius:4px;width:'+100*result.probabilities[i]+'%"></div></div></td></tr>').join('')+'</tbody></table><p class="muted">各確率は独立した判定で、合計100%にはなりません。</p>';
  }
  function showHand(){const h=hands[Number(select.value)||0];handBox.querySelectorAll('input').forEach((el,i)=>el.value=h[i]);}
  select.addEventListener('change',()=>{showHand();update();});
  handBox.addEventListener('input',e=>{if(!e.target.validity.valid||e.target.value==='')return;hands[Number(select.value)||0][Number(e.target.dataset.index)]=Number(e.target.value);update();});
  handBox.addEventListener('focusout',showHand);
  document.querySelector('#player-count').addEventListener('change',()=>{update();showHand();});
  document.querySelector('#buildings').addEventListener('change',update);
  document.querySelector('#buildings').addEventListener('click',update);
  document.querySelector('#add').addEventListener('click',update);
  update();
})();
