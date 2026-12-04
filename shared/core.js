/* 決策樹共用模組：資料模型 + AI（真的 OpenAI 經由 server.py，失敗或沒設定就用示範資料）
 *
 * 節點種類
 *   question  問題（根節點，或某個結果之後「接著問」長出的子樹）
 *   decision  我可以做的決定（question 的子節點）
 *   outcome   可能的結果（decision 的子節點），帶 tone（好/普通/壞）與 like（可能性）
 *             outcome 的子節點是新的 question → 形成 subtree
 *   advice    建議，掛在 question.advice 陣列
 *
 * 語言：有載入 shared/i18n.js 時跟著全域 lang（en / ja / zh-Hant），否則用繁體中文。
 */
(function () {
  /* 輸入法（中文/日文）選字時按 Enter 只用來選字，不送出。
   * 在 capture 階段攔截，所有輸入框（含 <form> 原生送出）都適用。
   * Safari 會在 compositionend 之後才送出確認選字的 Enter keydown（isComposing=false、keyCode=229），
   * 所以也擋掉 keyCode 229 與 compositionend 後一瞬間的 Enter。 */
  let composing = false, composeEnd = 0;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; composeEnd = performance.now(); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (composing || e.isComposing) { e.stopImmediatePropagation(); return; }
    if (e.keyCode === 229 || performance.now() - composeEnd < 80) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let seq = 0;
  const uid = () => 'n' + Date.now().toString(36) + (seq++).toString(36);
  /* global lang */
  const L = () => (typeof lang !== 'undefined' && ['en', 'ja', 'zh-Hant'].includes(lang) ? lang : 'zh-Hant');
  const T = (zh, en, ja) => ({ 'zh-Hant': zh, en, ja });
  const tx = (o) => (typeof o === 'string' ? o : o[L()]);
  const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
  const same = (o, text) => (typeof o === 'string' ? o === text : Object.values(o).includes(text));
  const short = (s, n) => {
    n = n || (L() === 'en' ? 32 : 14);
    return s.length > n ? s.slice(0, n) + '…' : s;
  };

  const LABELS = {
    'zh-Hant': { good: '好結果', neutral: '普通', bad: '壞結果', high: '很可能', mid: '有可能', low: '不太可能' },
    en: { good: 'Good', neutral: 'Neutral', bad: 'Bad', high: 'Likely', mid: 'Possible', low: 'Unlikely' },
    ja: { good: '良い結果', neutral: '普通', bad: '悪い結果', high: '起こりやすい', mid: 'ありうる', low: '起こりにくい' },
  };
  const mk = (k, w) => ({ w, get label() { return LABELS[L()][k]; } });
  const TONE = { good: mk('good', 2), neutral: mk('neutral', 0), bad: mk('bad', -2) };
  const LIKE = { high: mk('high', 0.6), mid: mk('mid', 0.3), low: mk('low', 0.1) };

  /* ---------- 示範資料（三語），越前面越優先比對 ---------- */
  const LIB = [
    {
      match: /沒預算|沒有預算|no budget|予算がない/i,
      decisions: [
        {
          text: T('請主管給出具體時間點與條件，並用 email 留下紀錄', 'Ask for a concrete timeline and criteria, confirmed by email', '具体的な時期と条件を上司に確認し、メールで記録を残す'),
          outcomes: [
            { text: T('約好下一季再談，條件清楚', 'Agree to revisit next quarter with clear criteria', '来期に再度話す約束ができ、条件も明確に'), tone: 'good', like: 'mid' },
            { text: T('主管含糊帶過，不願承諾', 'Manager stays vague and won’t commit', '上司が言葉を濁し、約束してくれない'), tone: 'neutral', like: 'high' },
          ],
        },
        {
          text: T('改爭取非薪資補償：獎金、股票、假期或培訓預算', 'Negotiate other perks: bonus, equity, time off or training', '給与以外の待遇を交渉する：賞与・株式・休暇・研修費'),
          outcomes: [
            { text: T('拿到一次性獎金或額外假期', 'Get a one-time bonus or extra time off', '一時金や追加の休暇をもらえる'), tone: 'good', like: 'mid' },
            { text: T('補償很象徵性，實質幫助不大', 'The perk is a token and doesn’t help much', '形だけの待遇で、実質的な助けにならない'), tone: 'neutral', like: 'mid' },
          ],
        },
        {
          text: T('開始低調看外部機會', 'Quietly start looking at outside offers', 'ひそかに社外の機会を探し始める'),
          outcomes: [
            { text: T('找到薪資更好的工作', 'Find a better-paying job', 'もっと給料のいい仕事が見つかる'), tone: 'good', like: 'mid' },
            { text: T('市場行情其實跟現在差不多', 'The market pays about the same as now', '相場は今とあまり変わらない'), tone: 'neutral', like: 'mid' },
            { text: T('被公司發現，信任下降', 'The company finds out and trust drops', '会社に知られ、信頼が下がる'), tone: 'bad', like: 'low' },
          ],
        },
      ],
      rec: {
        index: 0,
        reason: T(
          '「沒預算」通常代表「不是現在」，而不是「不行」。把時間點和條件白紙黑字定下來，成本最低、也最不傷關係。',
          '“No budget” usually means “not now”, not “no”. Pinning down the timing and criteria in writing costs the least and protects the relationship.',
          '「予算がない」は多くの場合「今は無理」という意味で、「ダメ」ではありません。時期と条件を文書で決めておくのが、最も低コストで関係も損ないません。'
        ),
        tips: [
          T('問清楚：達到什麼目標、在哪個時間點可以重新談', 'Ask which targets to hit and when you can revisit', 'どんな目標を達成すれば、いつ再交渉できるかを聞く'),
          T('會後寄一封摘要 email，請主管確認', 'Send a recap email afterward and ask your manager to confirm', '面談後に要点をメールで送り、上司に確認してもらう'),
          T('同時更新履歷，保留選擇權', 'Update your résumé in parallel to keep your options open', '並行して履歴書を更新し、選択肢を残しておく'),
        ],
      },
    },
    {
      match: /加薪|調薪|薪水|薪資|raise|salary|\bpay\b|昇給|給料|給与/i,
      decisions: [
        {
          text: T('準備好績效證據與市場行情，主動約一對一談', 'Prepare evidence and market data, then request a 1:1', '実績と相場データを準備し、自分から 1on1 を申し込む'),
          outcomes: [
            { text: T('主管同意，加薪 8–15%', 'Manager agrees to an 8–15% raise', '上司が同意し、8〜15% の昇給'), tone: 'good', like: 'mid' },
            {
              text: T('主管認同，但說「現在沒預算」', 'Manager agrees but says there’s no budget right now', '上司は認めるが「今は予算がない」と言う'),
              tone: 'neutral', like: 'high',
              followup: T('主管說「現在沒預算」，我接下來怎麼做？', 'My manager says there’s no budget right now. What do I do next?', '上司に「今は予算がない」と言われた。次にどうする？'),
            },
            { text: T('主管不認同我的貢獻', 'Manager doesn’t recognize my contribution', '上司が自分の貢献を認めない'), tone: 'bad', like: 'low' },
          ],
        },
        {
          text: T('等年度考核時再提', 'Wait for the annual review', '年次評価のタイミングまで待つ'),
          outcomes: [
            { text: T('跟著全公司調薪，幅度有限', 'Get the company-wide adjustment, which is small', '全社一律の昇給で、幅は小さい'), tone: 'neutral', like: 'high' },
            { text: T('考核結果好，拿到較大調幅', 'A strong review earns a bigger raise', '評価が良く、大きめの昇給になる'), tone: 'good', like: 'mid' },
            { text: T('預算早已分配完，錯過時機', 'The budget is already set and I missed the window', '予算はすでに配分済みで、タイミングを逃す'), tone: 'bad', like: 'mid' },
          ],
        },
        {
          text: T('先拿到外部 offer 當籌碼', 'Get an outside offer as leverage', '先に他社のオファーを取って交渉材料にする'),
          outcomes: [
            { text: T('公司提出 counter offer，大幅加薪', 'The company counters with a big raise', '会社がカウンターオファーを出し、大幅昇給'), tone: 'good', like: 'mid' },
            { text: T('公司不挽留，我得決定要不要走', 'No counter, so I have to decide whether to leave', '会社は引き止めず、辞めるか決めることになる'), tone: 'bad', like: 'mid' },
            { text: T('主管覺得被威脅，關係變僵', 'Manager feels threatened and the relationship sours', '上司が脅されたと感じ、関係がぎくしゃくする'), tone: 'bad', like: 'low' },
          ],
        },
        {
          text: T('先不談錢，改爭取升遷或更大的職責', 'Skip money for now and push for a promotion or more scope', 'お金の話は後にして、昇進や責任範囲の拡大を目指す'),
          outcomes: [
            { text: T('拿到新職責，半年後籌碼更強', 'New responsibilities give me more leverage in six months', '新しい役割を得て、半年後の交渉材料が強くなる'), tone: 'good', like: 'mid' },
            { text: T('工作量變多，薪水沒變', 'More work, same pay', '仕事は増えたが、給料は同じ'), tone: 'bad', like: 'mid' },
          ],
        },
      ],
      rec: {
        index: 0,
        reason: T(
          '主動準備好證據去談，好結果的機率最高；最常見的「沒預算」也不算失敗，可以順勢約定下次時間。外部 offer 籌碼大，但關係風險也大，適合當備案。',
          'Going in prepared gives the best odds of a good outcome. The most likely answer, “no budget”, isn’t a failure either: use it to set a date to revisit. An outside offer is strong leverage but risks the relationship, so keep it as plan B.',
          '準備して自分から話すのが、良い結果につながる確率が最も高い方法です。よくある「予算がない」も失敗ではなく、次に話す時期を決めるきっかけになります。他社のオファーは強い材料ですが関係を損なうリスクも大きいので、代替案にしましょう。'
        ),
        tips: [
          T('列出過去一年 3 個可量化的成果', 'List three measurable wins from the past year', 'この 1 年で数字で示せる成果を 3 つ挙げる'),
          T('查好同職位的市場行情，給一個具體數字', 'Look up market pay for your role and name a specific number', '同職種の相場を調べ、具体的な金額を提示する'),
          T('選在專案成功後、預算規劃前提出', 'Ask right after a project win, before budgets are set', 'プロジェクト成功の直後、予算策定の前に切り出す'),
          T('先想好主管說「沒預算」時的下一步', 'Decide in advance what you’ll do if you hear “no budget”', '「予算がない」と言われたときの次の一手を決めておく'),
        ],
      },
    },
    {
      match: /換工作|離職|跳槽|change jobs|switch jobs|new job|job change|転職|退職/i,
      decisions: [
        {
          text: T('先找好下一份工作再提離職', 'Line up the next job before resigning', '次の仕事を決めてから退職を伝える'),
          outcomes: [
            { text: T('無縫接軌，薪資提升', 'A seamless move with a pay bump', '空白なく移れて、給料も上がる'), tone: 'good', like: 'mid' },
            { text: T('找得比預期久，要撐一段時間', 'The search takes longer than expected', '想定より探すのに時間がかかる'), tone: 'neutral', like: 'high' },
          ],
        },
        {
          text: T('先離職，休息一陣子再找', 'Quit first, take a break, then search', '先に退職し、少し休んでから探す'),
          outcomes: [
            { text: T('好好充電，找到更適合的方向', 'Recharge and find a better-fitting direction', 'しっかり充電でき、合う方向が見つかる'), tone: 'good', like: 'mid' },
            { text: T('空窗期拉長，經濟壓力變大', 'The gap drags on and money gets tight', '空白期間が長引き、経済的に苦しくなる'), tone: 'bad', like: 'mid' },
          ],
        },
        {
          text: T('先在公司內部轉調看看', 'Try an internal transfer first', 'まず社内異動を検討する'),
          outcomes: [
            { text: T('換到更喜歡的團隊', 'Move to a team I like more', 'もっと好きなチームに移れる'), tone: 'good', like: 'low' },
            { text: T('內部沒有合適的缺', 'No suitable internal openings', '社内に合うポジションがない'), tone: 'neutral', like: 'high' },
          ],
        },
      ],
      rec: {
        index: 0,
        reason: T(
          '騎驢找馬讓你保有談判籌碼與收入，是風險最低的路。除非現在的工作已嚴重影響身心健康。',
          'Searching while employed keeps your income and your leverage. It’s the lowest-risk path, unless your current job is seriously hurting your health.',
          '在職中に転職活動をすれば、収入と交渉力を保てます。今の仕事が心身に深刻な影響を与えていない限り、最もリスクの低い道です。'
        ),
        tips: [
          T('先準備 3–6 個月的生活費', 'Save three to six months of living expenses', '3〜6 か月分の生活費を確保する'),
          T('每週固定投 5 份履歷，追蹤回覆率', 'Send five applications a week and track the reply rate', '毎週 5 社に応募し、返信率を記録する'),
        ],
      },
    },
  ];

  const GENERIC_DECISIONS = [
    T('直接行動，現在就去做', 'Act now and just do it', '今すぐ行動する'),
    T('先蒐集資訊、問問有經驗的人', 'Gather information and ask people with experience', 'まず情報を集め、経験者に聞く'),
    T('先小規模試水溫，降低風險', 'Run a small trial to lower the risk', '小さく試してリスクを下げる'),
    T('暫緩，設定一個時間點再重新評估', 'Hold off and set a date to reassess', 'いったん保留し、見直す日を決める'),
  ];
  const GENERIC_OUTCOMES = [
    {
      when: /暫緩|等|不做|維持|先不|hold|wait|not now|later|保留|待つ|見送|現状/i,
      list: [
        { text: T('維持現狀，風險低但沒有進展', 'Status quo: low risk, but no progress', '現状維持で、リスクは低いが進展もない'), tone: 'neutral', like: 'high' },
        { text: T('多了時間想清楚，之後做得更好', 'More time to think it through, so I act better later', '考える時間ができ、後でより良く動ける'), tone: 'good', like: 'mid' },
        { text: T('錯過最好的時機', 'I miss the best timing', '一番いいタイミングを逃す'), tone: 'bad', like: 'low' },
      ],
    },
    {
      when: /資訊|問|研究|了解|info|ask|research|learn|情報|聞く|調べ|相談/i,
      list: [
        { text: T('找到關鍵資訊，決定更有把握', 'Find the key facts and decide with confidence', '重要な情報が見つかり、自信を持って決められる'), tone: 'good', like: 'high' },
        { text: T('資訊太多，反而更猶豫', 'Too much information makes me more hesitant', '情報が多すぎて、かえって迷う'), tone: 'neutral', like: 'mid' },
      ],
    },
    {
      when: /試|小規模|trial|test|small|pilot|小さく/i,
      list: [
        { text: T('試出可行的做法，再放大', 'Find an approach that works, then scale it', 'うまくいくやり方が見つかり、広げられる'), tone: 'good', like: 'mid' },
        { text: T('規模太小，看不出結果', 'Too small to tell anything', '規模が小さすぎて結果がわからない'), tone: 'neutral', like: 'mid' },
        { text: T('花了時間，發現不適合', 'I spend the time and find it’s not a fit', '時間をかけた末に、合わないとわかる'), tone: 'bad', like: 'low' },
      ],
    },
    {
      when: /.*/,
      list: [
        { text: T('順利達成，比預期更好', 'It works out, better than expected', '順調に進み、期待以上の結果'), tone: 'good', like: 'mid' },
        { text: T('部分達成，需要再調整做法', 'It partly works and I need to adjust', '一部うまくいき、やり方の調整が必要'), tone: 'neutral', like: 'high' },
        { text: T('不如預期，付出時間或關係成本', 'It falls short and costs time or relationships', '期待外れで、時間や人間関係を失う'), tone: 'bad', like: 'low' },
      ],
    },
  ];
  const MORE_OUTCOMES = [
    { text: T('對方直接拒絕', 'The other side says no outright', '相手にはっきり断られる'), tone: 'bad', like: 'mid' },
    { text: T('對方同意，但附帶條件', 'They agree, but with conditions', '条件付きで受け入れられる'), tone: 'neutral', like: 'mid' },
    { text: T('對方拖延，遲遲沒有回覆', 'They stall and never really answer', '相手が先延ばしにして、返事がない'), tone: 'neutral', like: 'mid' },
    { text: T('出現沒預料到的副作用', 'An unexpected side effect shows up', '予想していなかった副作用が出る'), tone: 'bad', like: 'low' },
  ];
  // 某個結果真的發生之後，接下來可能怎麼發展（示範資料）
  const NEXT_OUTCOMES = [
    { text: T('情況穩定下來，慢慢回到正軌', 'Things settle down and gradually get back on track', '状況が落ち着き、少しずつ元に戻る'), tone: 'good', like: 'mid' },
    { text: T('影響持續一陣子，需要花力氣處理', 'The effects linger and take effort to deal with', 'しばらく影響が続き、対応に手間がかかる'), tone: 'neutral', like: 'high' },
    { text: T('連帶影響其他方面，情況變得更複雜', 'It spills over into other areas and gets more complicated', '他の面にも波及し、状況がより複雑になる'), tone: 'bad', like: 'mid' },
    { text: T('反而帶來意想不到的新機會', 'It unexpectedly opens up a new opportunity', '思いがけない新しいチャンスにつながる'), tone: 'good', like: 'low' },
  ];
  const TPL = {
    followGood: T('「{o}」之後，我要怎麼對應才能把好處最大化？', 'After “{o}”, how do I respond to make the most of it?', '「{o}」のあと、良さを最大化するにはどう対応する？'),
    followBad: T('如果真的「{o}」，我要怎麼對應？', 'If “{o}” really happens, how do I respond?', '本当に「{o}」になったら、どう対応する？'),
    followNeutral: T('「{o}」的話，我要怎麼對應？', 'If “{o}”, how do I respond?', '「{o}」なら、どう対応する？'),
    recReason: T(
      '綜合各結果的好壞與可能性，「{d}」的期望值最高（{v}），壞結果的代價相對可控。',
      'Weighing how good or bad each outcome is and how likely, “{d}” has the highest expected value ({v}) and a manageable downside.',
      '各結果の良し悪しと起こりやすさを総合すると、「{d}」の期待値が最も高く（{v}）、悪い結果のリスクも許容範囲です。'
    ),
    recReasonEmpty: T(
      '「{d}」看起來最直接，但還沒有任何結果可以評估，建議先展開它的可能結果。',
      '“{d}” looks the most direct, but there are no outcomes to weigh yet. Expand its possible outcomes first.',
      '「{d}」が最も直接的に見えますが、まだ評価できる結果がありません。先に起こりうる結果を広げましょう。'
    ),
    tipRisk: T('先想好如果「{x}」時的備案', 'Plan a fallback in case “{x}”', '「{x}」になった場合の代替案を考えておく'),
    tipSecond: T('「{x}」可以當作第二選擇', 'Keep “{x}” as your second choice', '「{x}」を第二候補にする'),
    tipCheck: T('設定一個檢查點，到時回來更新這棵樹', 'Set a checkpoint and come back to update this tree', '見直す日を決めて、そのときにこのツリーを更新する'),
  };

  const respondQ = (outcome) => MockAI.respondQ(outcome);
  const findEntry = (q) => LIB.find((e) => e.match.test(q || ''));
  const findCannedDecision = (e, text) => e && e.decisions.find((d) => same(d.text, text));

  /* ---------- 示範 AI ---------- */
  const MockAI = {
    async decisions(question, existing = []) {
      await sleep(700 + Math.random() * 500);
      const e = findEntry(question);
      const pool = (e ? e.decisions.map((d) => d.text) : GENERIC_DECISIONS).map(tx);
      const fresh = pool.filter((d) => !existing.includes(d));
      return fresh.length ? fresh : GENERIC_DECISIONS.map(tx).filter((d) => !existing.includes(d));
    },
    async outcomes(decision, question, existing = []) {
      await sleep(650 + Math.random() * 500);
      const d = findCannedDecision(findEntry(question), decision);
      let pool = d ? d.outcomes : GENERIC_OUTCOMES.find((g) => g.when.test(decision)).list;
      // 「想更多」時補上常被漏掉的反應：拒絕、附條件、拖延
      if (existing.length) pool = pool.concat(MORE_OUTCOMES);
      return pool.map((o) => ({ text: tx(o.text), tone: o.tone, like: o.like })).filter((o) => !existing.includes(o.text));
    },
    async next(existing = []) {
      await sleep(650 + Math.random() * 500);
      return NEXT_OUTCOMES.map((o) => ({ text: tx(o.text), tone: o.tone, like: o.like })).filter((o) => !existing.includes(o.text));
    },
    async followup(outcome) {
      await sleep(400);
      return respondQ(outcome);
    },
    respondQ(outcome) {
      for (const e of LIB) for (const d of e.decisions) for (const o of d.outcomes) if (o.followup && same(o.text, outcome.text)) return tx(o.followup);
      const k = outcome.tone === 'good' ? 'followGood' : outcome.tone === 'bad' ? 'followBad' : 'followNeutral';
      return fill(tx(TPL[k]), { o: short(outcome.text) });
    },
    async recommend(qNode) {
      await sleep(900 + Math.random() * 500);
      const ds = qNode.children;
      if (!ds.length) return null;
      const scored = ds.map((d) => ({ d, s: score(d) })).sort((a, b) => b.s - a.s);
      const e = findEntry(qNode.text);
      if (e && e.rec) {
        const canned = ds.find((d) => same(e.decisions[e.rec.index].text, d.text));
        if (canned && Math.abs(score(canned) - scored[0].s) < 0.35) return { pickId: canned.id, reason: tx(e.rec.reason), tips: e.rec.tips.map(tx) };
      }
      const best = scored[0].d;
      const risk = best.children.filter((o) => o.tone === 'bad').sort((a, b) => LIKE[b.like].w - LIKE[a.like].w)[0];
      const tips = [];
      if (risk) tips.push(fill(tx(TPL.tipRisk), { x: short(risk.text, L() === 'en' ? 40 : 18) }));
      if (scored[1]) tips.push(fill(tx(TPL.tipSecond), { x: short(scored[1].d.text, L() === 'en' ? 40 : 16) }));
      tips.push(tx(TPL.tipCheck));
      const dn = short(best.text, L() === 'en' ? 48 : 20);
      return {
        pickId: best.id,
        reason: best.children.length ? fill(tx(TPL.recReason), { d: dn, v: fmt(scored[0].s) }) : fill(tx(TPL.recReasonEmpty), { d: dn }),
        tips,
      };
    },
  };

  /* ---------- 樹的工具 ---------- */
  function node(type, text, by = 'me', extra = {}) {
    return { id: uid(), type, text, by, children: [], ...(type === 'question' ? { advice: [], rec: null } : {}), ...extra };
  }
  function score(d) {
    if (!d.children || !d.children.length) return 0;
    return d.children.reduce((s, o) => s + TONE[o.tone].w * LIKE[o.like].w, 0);
  }
  const fmt = (s) => (s > 0 ? '+' : '') + s.toFixed(1);
  function find(root, id) {
    if (root.id === id) return root;
    for (const c of root.children) {
      const f = find(c, id);
      if (f) return f;
    }
    return null;
  }
  function parentOf(root, id) {
    for (const c of root.children) {
      if (c.id === id) return root;
      const p = parentOf(c, id);
      if (p) return p;
    }
    return null;
  }
  function pathTo(root, id, acc = []) {
    acc.push(root);
    if (root.id === id) return acc;
    for (const c of root.children) {
      const r = pathTo(c, id, acc.slice());
      if (r) return r;
    }
    return null;
  }
  function count(root) {
    return 1 + root.children.reduce((s, c) => s + count(c), 0);
  }

  const Store = {
    load(key) {
      try {
        const v = localStorage.getItem(key);
        return v ? JSON.parse(v) : null;
      } catch (e) {
        return null;
      }
    },
    save(key, val) {
      try {
        localStorage.setItem(key, JSON.stringify(val));
      } catch (e) {}
    },
    clear(key) {
      try {
        localStorage.removeItem(key);
      } catch (e) {}
    },
  };

  const EXAMPLE_LIST = [
    { icon: '💰', text: T('我想跟主管談加薪', 'I want to ask my manager for a raise', '上司に昇給を相談したい') },
    { icon: '🧳', text: T('要不要換工作？', 'Should I change jobs?', '転職すべき？') },
    { icon: '🏠', text: T('該買房還是繼續租房？', 'Buy a home or keep renting?', '家を買う？それとも賃貸を続ける？') },
    { icon: '🚀', text: T('要不要離職去創業？', 'Should I quit to start a company?', '会社を辞めて起業する？') },
    { icon: '🎓', text: T('要不要去讀研究所？', 'Should I go to grad school?', '大学院に進むべき？') },
  ];

  /* ---------- 真的 AI：透過本機 server.py 呼叫 OpenAI，失敗時退回示範資料 ---------- */
  const LANG_NAME = { 'zh-Hant': 'Traditional Chinese as written in Taiwan', en: 'English', ja: 'natural Japanese' };
  const system = () =>
    'You are a practical, warm decision coach who helps the user break a hard choice into a decision tree. ' +
    `Write every piece of text you return in ${LANG_NAME[L()]}, even if the user's earlier notes are in another language. ` +
    'Be concrete and specific to the user’s situation; avoid generic platitudes. ' +
    'Keep each item short: at most about 30 CJK characters or 12 English words. ' +
    'Output only JSON in the requested format, nothing else.';
  const TONE_EN = { good: 'good', neutral: 'neutral', bad: 'bad' };
  const LIKE_EN = { high: 'likely', mid: 'possible', low: 'unlikely' };

  // 從根節點到 n 的路徑，寫成給模型看的脈絡
  function context(root, n) {
    const p = pathTo(root, n.id) || [n];
    return p
      .map((x) => {
        if (x.type === 'question') return `Question: ${x.text}`;
        if (x.type === 'decision') return `→ I choose: ${x.text}`;
        return `→ Outcome: ${x.text} (${TONE_EN[x.tone]}, ${LIKE_EN[x.like]})`;
      })
      .join('\n');
  }
  // 選取的結果（好/普通/壞 × 可能性）決定接下來思考的方向
  const TONE_AIM = {
    bad: 'Aim at damage control and recovery: stop the loss, save what can be saved, or find a way out.',
    neutral: 'Aim at tipping it toward a good result and keeping it from sliding into a bad one.',
    good: 'Aim at locking it in and making the most of it, and at closing off the ways it could still go wrong.',
  };
  const LIKE_AIM = {
    high: 'It is likely, so favour moves the user can prepare or start now, and be thorough.',
    mid: 'It may or may not happen, so favour moves that are ready to use if it does and cost little if it does not.',
    low: 'It is unlikely, so keep it light: cheap fallbacks or hedges, not big investments made in advance.',
  };
  const outcomeAim = (o) =>
    `The user rated this outcome ${TONE_EN[o.tone]} and ${LIKE_EN[o.like]}: "${o.text}". ${TONE_AIM[o.tone]} ${LIKE_AIM[o.like]}\n`;
  // 問題若是長在某個結果底下，把那個結果的評價變成方向
  const situationBlock = (root, q) => {
    const par = parentOf(root, q.id);
    return par && par.type === 'outcome' && TONE[par.tone] && LIKE[par.like] ? `Situation this question responds to:\n${outcomeAim(par)}\n` : '';
  };
  const adviceBlock = (q, intro) => (q.advice && q.advice.length ? `${intro}\n${q.advice.map((a) => '- ' + a.text).join('\n')}\n\n` : '');

  /* ---------- Google 登入：使用 AI 前必須登入 ---------- */
  const PENDING_KEY = 'dt-pending-q';
  const hang = () => new Promise(() => {});
  const Auth = {
    me: null,
    async check(force) {
      if (this.me && !force) return this.me;
      try {
        const r = await fetch('/api/auth/me', { cache: 'no-store' });
        this.me = r.ok ? await r.json() : { user: null };
      } catch (e) {
        this.me = { user: null };
      }
      return this.me;
    },
    // 回傳 'ok'（已登入）、'redirect'（正在前往 Google 登入）或 'unavailable'（伺服器沒設定登入）。
    // pending：登入回來後要自動開始的問題，先存在這個分頁的 sessionStorage。
    async ensure(pending) {
      const me = await this.check();
      if (me.user || me.anonymous) return 'ok';  // anonymous：伺服器開了免登入（ALLOW_ANONYMOUS）
      if (me.dev) {
        const r = await fetch('/api/auth/dev', { method: 'POST' }).catch(() => null);
        if (r && r.ok && (await this.check(true)).user) return 'ok';
      }
      if (!me.google) return 'unavailable';
      if (pending) try { sessionStorage.setItem(PENDING_KEY, pending); } catch (e) {}
      const lang = new URLSearchParams(location.search).get('lang');
      location.href = '/api/auth/google/start?return_to=' + encodeURIComponent(lang ? `/?lang=${lang}` : '/');
      return 'redirect';
    },
    // 登入回來後取出（並清掉）先前存的問題
    takePending() {
      try { const v = sessionStorage.getItem(PENDING_KEY); sessionStorage.removeItem(PENDING_KEY); return v; } catch (e) { return null; }
    },
  };

  let status = null;
  const listeners = [];
  const authListeners = [];
  const AI = {
    async status() {
      if (status) return status;
      try {
        const r = await fetch('/api/status', { cache: 'no-store' });
        status = r.ok ? await r.json() : { ready: false };
      } catch (e) {
        status = { ready: false };
      }
      return status;
    },
    onError(fn) { listeners.push(fn); },
    async ask(user) {
      const r = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'system', content: system() }, { role: 'user', content: user }] }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { Auth.me = null; const e = new Error('login_required'); e.loginRequired = true; throw e; }
      if (r.status === 429 && j.error === 'daily_limit') throw new Error(t('ai.limit', { n: j.limit }));
      if (r.status === 429 && j.error === 'busy') throw new Error(t('ai.busy'));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      return JSON.parse(j.content);
    },
    // 真的 AI 失敗時，通知畫面並改用示範資料
    // 沒登入就先去登入（頁面會離開，這次呼叫不會回來）；登入過期也一樣
    async run(real, fallback) {
      const a = await Auth.ensure();
      if (a !== 'ok') { if (a === 'unavailable') authListeners.forEach((fn) => fn(a)); return hang(); }
      const s = await AI.status();
      if (!s.ready) return fallback();
      try {
        return await real();
      } catch (e) {
        if (e.loginRequired) { await Auth.ensure(); return hang(); }
        listeners.forEach((fn) => fn(e));
        return fallback();
      }
    },
    onAuth(fn) { authListeners.push(fn); },

    decisions(root, q) {
      const existing = q.children.map((c) => c.text);
      return AI.run(async () => {
        const out = await AI.ask(
          `Decision path so far (from the starting point):\n${context(root, q)}\n\n` +
            `Question to answer now (the user's own words — read all of it):\n${q.text}\n\n` +
            `Actions already listed (do not repeat or rephrase them): ${existing.length ? existing.join(' | ') : 'none'}\n\n` +
            situationBlock(root, q) +
            adviceBlock(q, 'The user’s own thoughts:') +
            `First work out, silently: (1) the goal the user wants to reach, (2) why, (3) any plan they have ALREADY settled on (what, with whom, when), ` +
            `and (4) what the other side would need solved before saying yes (the main obstacle).\n` +
            `Then propose actions that answer THIS question head-on:\n` +
            `- If the user has already decided what to do (e.g. "I'll ask my landlord next week to fix the heater"), do NOT re-suggest that plan, and do NOT suggest side preparation ` +
            `(drafting documents, consulting lawyers or accountants, researching, making checklists). Instead give different ways to carry out that plan: ` +
            `the concrete proposal, offer or request the user brings to the other side — what they ask for and how the problem gets solved for the other side ` +
            `(e.g. "offer to split the repair cost", "ask them to send their own repairman", "propose a rent cut until it's fixed").\n` +
            `- If the user has not decided yet, give different strategies that each directly move toward the goal; doing nothing or waiting counts only if it is a real option.\n` +
            `- Each action must be a genuinely different way of removing that obstacle, so choosing between them leads to different outcomes. Each one is a different answer to the obstacle itself ` +
            `(in the landlord example: who pays or who does the repair) — not a supporting gesture such as offering to help, a transition period, ` +
            `handling paperwork or notifying people; those are details of one strategy, not strategies. Not steps of one plan, not the same idea reworded.\n` +
            `- If a situation is given above, every action must follow its aim and weight.\n` +
            `- Stay inside what the user wants. Do not add demands or facts they never mentioned (compensation, new roles, keeping shares, legal threats).\n` +
            `- Write each as the action itself, specific to this situation, short. No prefixes like "I say:" and no repeating the date or the person already given.\n` +
            (existing.length
              ? `The actions so far are not exhaustive. Return only 1–3 important strategies that are missing, following the same rules.\n`
              : `Return 3–4 actions.\n`) +
            `Output format: {"decisions": ["...", "..."]}`
        );
        const list = (out.decisions || []).filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim());
        if (!list.length) throw new Error('no choices returned');
        return list.filter((s) => !existing.includes(s));
      }, () => MockAI.decisions(q.text, existing));
    },

    outcomes(root, d) {
      if (d.type === 'outcome') return AI.next(root, d);
      const q = parentOf(root, d.id);
      const existing = d.children.map((c) => c.text);
      return AI.run(async () => {
        const task = existing.length
          ? `The outcomes listed so far are NOT exhaustive. Check them against the full range of how this could realistically play out, ` +
            `then return ONLY the important possibilities that are missing (1–4 items). Each new item must not overlap with any existing one.\n`
          : `List 3–5 outcomes that are MECE: mutually exclusive (no two describe the same situation) and collectively exhaustive (together they cover what can realistically happen).\n`;
        const out = await AI.ask(
          `Decision path so far (from the starting point):\n${context(root, d)}\n\n` +
            `Question: ${q ? q.text : ''}\nMy choice: ${d.text}\n` +
            `Outcomes already listed: ${existing.length ? '\n' + existing.map((s) => '- ' + s).join('\n') : 'none'}\n\n` +
            task +
            `Split by how things could actually play out, checking every dimension:\n` +
            `- How the other people involved respond: they agree fully / agree with conditions or counter-propose / refuse / stall or don't respond.\n` +
            `- What happens to me: money, time, career, relationships, health — including side effects nobody intended.\n` +
            `- These are things to check, not buckets to fill one each. Start from the most likely way this goes and split it into its distinct versions: ` +
            `if success is the likely path, list its different kinds (e.g. a clear win vs a smaller win with trade-offs); if failure is, list its different kinds (a clean no vs a costly failure).\n` +
            `Then rate each one honestly:\n` +
            `- Let this situation decide the mix of good, neutral and bad. A careful, low-risk choice may have mostly good outcomes; a long shot may have mostly bad ones. ` +
            `Do not default to one good outcome, and do not leave out failure when it is realistic.\n` +
            `- tone is what the outcome means for the user's goal, not whether the other side said yes: a yes with acceptable conditions can still be good.\n` +
            `- Honestly estimate how likely each is.\n` +
            `tone: good | neutral | bad. like: high (likely) | mid (possible) | low (unlikely).\n` +
            `Output format: {"outcomes": [{"text": "...", "tone": "good|neutral|bad", "like": "high|mid|low"}]}`
        );
        const list = (out.outcomes || [])
          .filter((o) => o && typeof o.text === 'string' && o.text.trim())
          .map((o) => ({ text: o.text.trim(), tone: TONE[o.tone] ? o.tone : 'neutral', like: LIKE[o.like] ? o.like : 'mid' }));
        if (!list.length) throw new Error('no outcomes returned');
        return list.filter((o) => !existing.includes(o.text));
      }, () => MockAI.outcomes(d.text, q ? q.text : '', existing));
    },

    // 假設某個結果真的發生了，接下來可能怎麼發展（結果底下再長出結果）
    next(root, o) {
      const existing = o.children.filter((c) => c.type === 'outcome').map((c) => c.text);
      return AI.run(async () => {
        const out = await AI.ask(
          `Decision path so far (from the starting point):\n${context(root, o)}\n\n` +
            `Assume the last outcome ("${o.text}") actually happened. What could realistically happen next as a direct consequence?\n` +
            `Consequences already listed: ${existing.length ? '\n' + existing.map((s) => '- ' + s).join('\n') : 'none'}\n\n` +
            (existing.length
              ? `The consequences so far are NOT exhaustive. Return ONLY the important possibilities that are missing (1–4 items), none overlapping an existing one.\n`
              : `List 3–5 consequences that are mutually exclusive and together cover what can realistically happen next.\n`) +
            `Consider how the other people involved react next, and what it means for me: money, time, career, relationships, health. ` +
            `Let this situation decide how many are good, neutral or bad (do not default to one good one), include failure when it is realistic, and honestly estimate how likely each is.\n` +
            `tone: good | neutral | bad. like: high (likely) | mid (possible) | low (unlikely).\n` +
            `Output format: {"outcomes": [{"text": "...", "tone": "good|neutral|bad", "like": "high|mid|low"}]}`
        );
        const list = (out.outcomes || [])
          .filter((x) => x && typeof x.text === 'string' && x.text.trim())
          .map((x) => ({ text: x.text.trim(), tone: TONE[x.tone] ? x.tone : 'neutral', like: LIKE[x.like] ? x.like : 'mid' }));
        if (!list.length) throw new Error('no outcomes returned');
        return list.filter((x) => !existing.includes(x.text));
      }, () => MockAI.next(existing));
    },

    followup(root, o) {
      return AI.run(async () => {
        const out = await AI.ask(
          `Decision path so far (from the starting point):\n${context(root, o)}\n\n` +
            `Assume the last outcome actually happened. Write the one question about how the user should respond to it — what they can actually do now.\n` +
            outcomeAim(o) +
            `The question must point in that direction. ` +
            `Write it in the first person, the way the user would ask it, e.g. "If X happens, how do I respond?". ` +
            `Use the same language as the decision path.\nOutput format: {"question": "..."}`
        );
        if (typeof out.question !== 'string' || !out.question.trim()) throw new Error('no question returned');
        return out.question.trim();
      }, () => MockAI.followup(o));
    },

    recommend(root, q) {
      const ds = q.children;
      if (!ds.length) return Promise.resolve(null);
      return AI.run(async () => {
        const list = ds
          .map((d, i) => `${i + 1}. ${d.text}\n` + (d.children.length ? d.children.map((o) => `   - ${o.text} (${TONE_EN[o.tone]}, ${LIKE_EN[o.like]})`).join('\n') : '   - (no outcomes listed yet)'))
          .join('\n');
        const out = await AI.ask(
          `Decision path so far (from the starting point):\n${context(root, q)}\n\n` +
            `Choices and their possible outcomes:\n${list}\n\n` +
            adviceBlock(q, 'The user’s own advice and thoughts (take them seriously):') +
            `Compare the choices and pick the one you recommend most. "reason": 2–3 sentences on the trade-off (may run longer than the item limit: up to about 120 CJK characters or 60 English words). ` +
            `"tips": 2–4 concrete actions the user can take right away.\n` +
            `Output format: {"pick": <choice number, an integer starting at 1>, "reason": "...", "tips": ["..."]}`
        );
        const i = parseInt(out.pick, 10) - 1;
        if (!(i >= 0 && i < ds.length)) throw new Error('recommended choice number is out of range');
        return { pickId: ds[i].id, reason: String(out.reason || '').trim(), tips: (out.tips || []).filter((s) => typeof s === 'string' && s.trim()) };
      }, () => MockAI.recommend(q));
    },
  };

  window.DT = {
    MockAI, AI, Auth, TONE, LIKE, node, score, fmt, find, parentOf, pathTo, count, Store, uid, sleep, context,
    get EXAMPLES() { return EXAMPLE_LIST.map((e) => ({ icon: e.icon, text: tx(e.text) })); },
  };
})();
