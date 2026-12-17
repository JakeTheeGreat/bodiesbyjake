/**
 * Bodies By Jake — Listen
 * Individual blog posts only (/blog/<slug>.html). Plays /audio/<slug>.mp3.
 * If that file is missing, falls back to the browser Web Speech API with
 * follow-along highlighting. Other pages must not include this file: they
 * have no narration and must not fall back to speech synthesis.
 */
(function (root) {
  'use strict';

  var GOLD_RATES = [1, 1.25, 1.5];
  var IOS_CHUNK = 200;
  var SKIP_CLOSEST = 'nav, .site-top, footer, form, #consult, .bbj-listen, script, style, svg, noscript, figcaption, .faq-arrow, .hero-actions, .urgency-banner, .nav-cta, .hero-stats, .google-reviews-badge, .gr-nav, .btn-primary, .btn-ghost, .blog-card-link, .section-eyebrow, .hero-eyebrow, .blog-card-date';
  var SKIP_SECTION_IDS = {
    consult: true,
    app: true,
    blog: true,
    transformations: true
  };
  var BLOCK_SEL = 'p, h1, h2, h3, h4, li, blockquote, figcaption, dt, dd, .hero-sub, .hero-headline, .section-body, .section-title, .faq-q, .faq-a, .card-name';

  var state = {
    inited: false,
    supported: false,
    roots: [],
    sentences: [],
    index: 0,
    playing: false,
    paused: false,
    rate: 1,
    voice: null,
    player: null,
    playBtn: null,
    stopBtn: null,
    statusEl: null,
    speedBtns: [],
    currentUtterance: null,
    voicesReady: false,
    mode: 'speech',
    audio: null,
    scrubEl: null,
    timeCurEl: null,
    timeDurEl: null,
    seeking: false
  };

  function isIOS() {
    var ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function speechSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
  }

  function audioUrlForPage() {
    var path = (location.pathname || '').replace(/\/+$/, '') || '/';
    var slug = null;
    var match;
    if (path === '/' || path === '/index.html') {
      slug = 'home';
    } else if (path === '/blog' || path === '/blog/index.html') {
      slug = 'blog';
    } else if ((match = path.match(/^\/blog\/([^/]+?)(?:\.html)?$/))) {
      slug = match[1];
    } else if ((match = path.match(/^\/([^/]+?)(?:\.html)?$/))) {
      slug = match[1];
    }
    if (!slug || slug === 'index') return null;
    return '/audio/' + encodeURIComponent(slug) + '.mp3';
  }

  function probeAudio(url, cb) {
    var audio = new Audio();
    var settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeEventListener('loadedmetadata', onOk);
      audio.removeEventListener('error', onErr);
      cb(ok ? audio : null);
    }
    function onOk() { finish(true); }
    function onErr() { finish(false); }
    var timer = window.setTimeout(function () { finish(false); }, 5000);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', onOk);
    audio.addEventListener('error', onErr);
    try {
      audio.src = url;
      audio.load();
    } catch (e) {
      finish(false);
      return;
    }
    if (audio.readyState >= 1) finish(true);
  }

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function updateProgress() {
    if (state.mode !== 'mp3' || !state.audio) return;
    var duration = state.audio.duration;
    var current = state.audio.currentTime || 0;
    if (!isFinite(duration)) duration = 0;
    if (state.timeCurEl) state.timeCurEl.textContent = formatTime(current);
    if (state.timeDurEl) state.timeDurEl.textContent = formatTime(duration);
    if (state.scrubEl && !state.seeking) {
      state.scrubEl.max = String(duration || 0);
      state.scrubEl.value = String(current);
    }
    if (state.playing && !state.paused) {
      setStatus('Playing ' + formatTime(current) + ' of ' + formatTime(duration));
    }
  }

  function attachProgress(player) {
    var row = document.createElement('div');
    row.className = 'bbj-listen-progress-row';

    var current = document.createElement('span');
    current.className = 'bbj-listen-time';
    current.textContent = '0:00';

    var scrub = document.createElement('input');
    scrub.type = 'range';
    scrub.className = 'bbj-listen-scrub';
    scrub.min = '0';
    scrub.max = '0';
    scrub.step = '0.1';
    scrub.value = '0';
    scrub.setAttribute('aria-label', 'Playback position');

    var duration = document.createElement('span');
    duration.className = 'bbj-listen-time';
    duration.textContent = '0:00';

    row.appendChild(current);
    row.appendChild(scrub);
    row.appendChild(duration);
    player.appendChild(row);

    state.scrubEl = scrub;
    state.timeCurEl = current;
    state.timeDurEl = duration;

    scrub.addEventListener('input', function () {
      state.seeking = true;
      current.textContent = formatTime(parseFloat(scrub.value) || 0);
    });
    function commitSeek() {
      if (state.audio) {
        try { state.audio.currentTime = parseFloat(scrub.value) || 0; } catch (e) {}
      }
      state.seeking = false;
      updateProgress();
    }
    scrub.addEventListener('change', commitSeek);
    scrub.addEventListener('keyup', function (e) {
      if (e.key === 'Enter') commitSeek();
    });
  }

  function insertPlayer(player, placement) {
    if (placement.nextSibling) placement.parentNode.insertBefore(player, placement.nextSibling);
    else placement.parentNode.appendChild(player);
  }

  function normalizeSpace(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Split text into speakable sentences. Numbers like 26.2 stay intact.
   * Long sentences are further split on ; or , so iOS does not cut off.
   */
  function splitSentences(text) {
    var input = normalizeSpace(text);
    if (!input) return [];
    var parts = [];
    var buf = '';
    var tokens = input.split(/(\s+)/);
    function flush() {
      var t = buf.trim();
      if (t) parts.push(t);
      buf = '';
    }
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      buf += tok;
      if (!/^\s+$/.test(tok)) {
        var trimmed = tok.replace(/["'”’)]+$/g, '');
        var ends = /[.!?]$/.test(trimmed);
        var decimal = /\d\.$/.test(trimmed) && tokens[i + 2] && /^\d/.test(tokens[i + 2]);
        var abbrev = /^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e|U\.S|U\.K)\.$/i.test(trimmed);
        if (ends && !decimal && !abbrev) flush();
      }
    }
    flush();
    return splitLongChunks(parts);
  }


  function joinKeepDelims(parts) {
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (/^[;:,]$/.test(parts[i]) && out.length) {
        out[out.length - 1] += parts[i];
      } else {
        out.push(parts[i]);
      }
    }
    return out;
  }

  function splitLongChunks(parts) {
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.length <= IOS_CHUNK) {
        out.push(p);
        continue;
      }
      var clauses = p.split(/([;:])\s+/); clauses = joinKeepDelims(clauses);
      var rebuilt = [];
      for (var c = 0; c < clauses.length; c++) {
        if (clauses[c].length <= IOS_CHUNK) {
          rebuilt.push(clauses[c]);
        } else {
          var bits = clauses[c].split(/(,)\s+/); bits = joinKeepDelims(bits);
          var acc = '';
          for (var b = 0; b < bits.length; b++) {
            if (acc && (acc + ' ' + bits[b]).length > IOS_CHUNK) {
              rebuilt.push(acc);
              acc = bits[b];
            } else {
              acc = acc ? acc + ' ' + bits[b] : bits[b];
            }
          }
          if (acc) rebuilt.push(acc);
        }
      }
      if (!rebuilt.length) rebuilt.push(p);
      out = out.concat(rebuilt);
    }
    return out;
  }

  function closestSkip(el) {
    if (!el || !el.closest) return true;
    return !!el.closest(SKIP_CLOSEST);
  }

  function inSkippedSection(el) {
    var sec = el.closest && el.closest('section[id]');
    if (sec && SKIP_SECTION_IDS[sec.id]) return true;
    return false;
  }

  function pageKind() {
    var path = (location.pathname || '').replace(/\/+$/, '') || '/';
    if (/\/blog\/index\.html$/.test(path) || path === '/blog') return 'page';
    if (/\/blog\/[^/]+\.html$/.test(path)) return 'blog-post';
    if (/\/faq\.html$/.test(path) || path === '/faq') return 'faq';
    if (path === '/' || path === '/index.html') return 'home';
    return 'page';
  }

  function findPlacement(kind) {
    if (kind === 'blog-post') {
      return document.querySelector('header.blog-hero .blog-byline') ||
        document.querySelector('header.blog-hero h1');
    }
    var heroSub = document.querySelector('header.hero .hero-sub, .hero .hero-sub');
    if (heroSub) return heroSub;
    var h1 = document.querySelector('header.hero h1, .hero h1, .hero .hero-headline');
    if (h1) return h1;
    var aboutTitle = document.querySelector('#about .section-title');
    return aboutTitle;
  }

  function collectRoots(kind) {
    var roots = [];
    if (kind === 'blog-post') {
      var title = document.querySelector('header.blog-hero h1');
      var article = document.querySelector('article.blog-article');
      if (title) roots.push(title);
      if (article) roots.push(article);
      return roots;
    }
    if (kind === 'faq') {
      ['header.hero h1', 'header.hero .hero-sub', '.faq-list'].forEach(function (sel) {
        var el = document.querySelector(sel);
        if (el) roots.push(el);
      });
      return roots;
    }
    if (kind === 'home') {
      ['p.hero-headline', '.hero .hero-sub', '#about', '#philosophy', '#services', '#faq'].forEach(function (sel) {
        var el = document.querySelector(sel);
        if (el) roots.push(el);
      });
      return roots;
    }
    var heroBits = document.querySelectorAll('header.hero h1, header.hero .hero-sub, .hero h1, .hero .hero-sub');
    heroBits.forEach(function (el) { roots.push(el); });
    var sections = document.querySelectorAll('section');
    sections.forEach(function (sec) {
      if (SKIP_SECTION_IDS[sec.id]) return;
      if (sec.querySelector('form')) return;
      if (sec.querySelector('p, h2, li, .section-body, .faq-list, .faq-a')) roots.push(sec);
    });
    return roots;
  }

  function textNodesIn(root) {
    var nodes = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        if (!node.nodeValue || !node.nodeValue.replace(/\s+/g, '')) return NodeFilter.FILTER_REJECT;
        var parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('.bbj-listen, script, style, svg, noscript, .faq-arrow')) return NodeFilter.FILTER_REJECT;
        if (closestSkip(parent) && !parent.closest('.faq-q, .faq-a')) return NodeFilter.FILTER_REJECT;
        if (inSkippedSection(parent) && !root.id) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n;
    while ((n = walker.nextNode())) nodes.push(n);
    return nodes;
  }

  function wrapWordsInRoot(root) {
    if (root.getAttribute && root.getAttribute('data-bbj-listen-wrapped') === '1') return;
    var nodes = textNodesIn(root);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (!node.parentNode) continue;
      if (node.parentElement && node.parentElement.classList.contains('bbj-w')) continue;
      var parts = node.nodeValue.split(/(\s+)/);
      if (parts.length === 1 && !parts[0].trim()) continue;
      var frag = document.createDocumentFragment();
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p];
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          frag.appendChild(document.createTextNode(part));
        } else {
          var span = document.createElement('span');
          span.className = 'bbj-w';
          span.textContent = part;
          frag.appendChild(span);
        }
      }
      node.parentNode.replaceChild(frag, node);
    }
    if (root.setAttribute) root.setAttribute('data-bbj-listen-wrapped', '1');
  }

  function wordsInRoot(root) {
    return Array.prototype.slice.call(root.querySelectorAll('.bbj-w'));
  }

  function buildSentences(roots) {
    var allWords = [];
    roots.forEach(function (root) {
      wrapWordsInRoot(root);
      wordsInRoot(root).forEach(function (w) { allWords.push(w); });
    });
    var sentences = [];
    var current = [];
    var lastBlock = null;
    function blockOf(word) {
      return word.closest('p, h1, h2, h3, h4, li, blockquote, figcaption, dt, dd, .hero-sub, .hero-headline, .section-body, .section-title, .faq-q, .faq-a, .card-name, .blog-card-date, .blog-card');
    }
    function pushCurrent() {
      if (!current.length) return;
      var text = current.map(function (w) { return w.textContent; }).join(' ');
      text = normalizeSpace(text);
      if (text) sentences.push({ text: text, words: current.slice() });
      current = [];
    }
    for (var i = 0; i < allWords.length; i++) {
      var word = allWords[i];
      var block = blockOf(word);
      if (current.length && block && lastBlock && block !== lastBlock) pushCurrent();
      lastBlock = block || lastBlock;
      var t = word.textContent;
      current.push(word);
      var trimmed = t.replace(/["'”’)]+$/g, '');
      var ends = /[.!?]$/.test(trimmed);
      var next = allWords[i + 1];
      var decimal = /\d\.$/.test(trimmed) && next && /^\d/.test(next.textContent);
      var abbrev = /^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e|U\.S|U\.K)\.$/i.test(trimmed);
      if (ends && !decimal && !abbrev) {
        // If this "sentence" is huge, leave it; speak() will clause-split the text
        // but highlighting stays on the full run. Re-split visually when long.
        if (normalizeSpace(current.map(function (w) { return w.textContent; }).join(' ')).length > IOS_CHUNK * 1.5) {
          var chunks = splitSentences(current.map(function (w) { return w.textContent; }).join(' '));
          var cursor = 0;
          var words = current.slice();
          current = [];
          chunks.forEach(function (chunk) {
            var need = chunk.split(' ').length;
            var slice = words.slice(cursor, cursor + need);
            // adjust if slightly off
            if (!slice.length) return;
            cursor += slice.length;
            sentences.push({ text: normalizeSpace(slice.map(function (w) { return w.textContent; }).join(' ')), words: slice });
          });
          if (cursor < words.length) {
            var rest = words.slice(cursor);
            sentences.push({ text: normalizeSpace(rest.map(function (w) { return w.textContent; }).join(' ')), words: rest });
          }
        } else {
          pushCurrent();
        }
      }
    }
    pushCurrent();
    return sentences;
  }

  function clearHighlight() {
    var active = document.querySelectorAll('.bbj-s-active, .bbj-w-active');
    for (var i = 0; i < active.length; i++) {
      active[i].classList.remove('bbj-s-active', 'bbj-w-active');
    }
  }

  function highlightSentence(index, wordIndex) {
    clearHighlight();
    var s = state.sentences[index];
    if (!s) return;
    s.words.forEach(function (w) { w.classList.add('bbj-s-active'); });
    var wi = typeof wordIndex === 'number' ? wordIndex : 0;
    if (wi < 0) wi = 0;
    if (wi >= s.words.length) wi = s.words.length - 1;
    if (s.words[wi]) {
      s.words[wi].classList.add('bbj-w-active');
      scrollToWord(s.words[wi]);
    }
  }

  var lastScrollEl = null;
  function scrollToWord(el) {
    if (!el || el === lastScrollEl) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var rect = el.getBoundingClientRect();
    var margin = 80;
    var out = rect.top < margin || rect.bottom > (window.innerHeight - margin);
    if (!out && lastScrollEl) return;
    lastScrollEl = el;
    try {
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
    } catch (e) {
      el.scrollIntoView(true);
    }
  }

  function wordIndexFromChar(text, charIndex) {
    if (charIndex == null || charIndex < 0) return 0;
    var seen = 0;
    var words = text.split(/(\s+)/);
    var count = -1;
    for (var i = 0; i < words.length; i++) {
      if (!words[i]) continue;
      if (!/^\s+$/.test(words[i])) count += 1;
      seen += words[i].length;
      if (seen > charIndex) return Math.max(0, count);
    }
    return Math.max(0, count);
  }

  function pickVoice(voices) {
    var list = voices || [];
    var en = list.filter(function (v) {
      return v && v.lang && /^en(-|_|$)/i.test(v.lang);
    });
    var pool = en.length ? en : list;
    var preferred = [
      /samantha/i,
      /google us english/i,
      /google uk english female/i,
      /premium/i,
      /enhanced/i,
      /natural/i,
      /microsoft (aria|jenny|guy|andrew|emma)/i,
      /nora/i,
      /ava/i,
      /siri/i,
      /karen/i,
      /moira/i,
      /daniel/i,
      /alex/i
    ];
    for (var i = 0; i < preferred.length; i++) {
      for (var j = 0; j < pool.length; j++) {
        if (preferred[i].test(pool[j].name || '')) return pool[j];
      }
    }
    var us = pool.filter(function (v) { return /en-US/i.test(v.lang); });
    var local = us.filter(function (v) { return v.localService; });
    return local[0] || us[0] || pool[0] || null;
  }

  function loadVoices() {
    if (!speechSupported()) return;
    var voices = window.speechSynthesis.getVoices() || [];
    if (voices.length) {
      state.voice = pickVoice(voices);
      state.voicesReady = true;
    }
  }

  function setStatus(msg) {
    if (state.statusEl) state.statusEl.textContent = msg || '';
  }

  function updateChrome() {
    if (!state.playBtn) return;
    var label = state.playBtn.querySelector('.bbj-listen-label');
    var icon = state.playBtn.querySelector('.bbj-listen-icon');
    if (state.playing && !state.paused) {
      state.playBtn.setAttribute('aria-label', 'Pause reading');
      state.playBtn.setAttribute('aria-pressed', 'true');
      if (label) label.textContent = 'Pause';
      if (icon) icon.innerHTML = '<rect x="4" y="3" width="5" height="14"/><rect x="11" y="3" width="5" height="14"/>';
      if (state.stopBtn) state.stopBtn.hidden = false;
    } else if (state.paused) {
      state.playBtn.setAttribute('aria-label', 'Resume reading');
      state.playBtn.setAttribute('aria-pressed', 'false');
      if (label) label.textContent = 'Resume';
      if (icon) icon.innerHTML = '<path d="M4 3v14l12-7z"/>';
      if (state.stopBtn) state.stopBtn.hidden = false;
    } else {
      state.playBtn.setAttribute('aria-label', 'Listen to this page');
      state.playBtn.setAttribute('aria-pressed', 'false');
      if (label) label.textContent = 'Listen';
      if (icon) icon.innerHTML = '<path d="M3 9v6h4l5 4V5L7 9H3zm10.5 3a3.5 3.5 0 0 0-1.5-2.89v5.78A3.5 3.5 0 0 0 13.5 12zm-1.5-7.17v1.54a6 6 0 0 1 0 11.26v1.54a7.5 7.5 0 0 0 0-14.34z"/>';
      if (state.stopBtn) state.stopBtn.hidden = true;
    }
    state.speedBtns.forEach(function (btn) {
      var val = parseFloat(btn.getAttribute('data-rate'));
      btn.setAttribute('aria-pressed', val === state.rate ? 'true' : 'false');
    });
  }

  function cancelSpeech() {
    state.currentUtterance = null;
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }

  function speakFrom(index) {
    if (index >= state.sentences.length) {
      stop(true);
      return;
    }
    state.index = index;
    state.playing = true;
    state.paused = false;
    var s = state.sentences[index];
    highlightSentence(index, 0);
    setStatus('Reading: ' + s.text);
    updateChrome();

    var u = new SpeechSynthesisUtterance(s.text);
    u.rate = state.rate;
    u.pitch = 1;
    u.volume = 1;
    u.lang = (state.voice && state.voice.lang) || 'en-US';
    if (state.voice) u.voice = state.voice;
    state.currentUtterance = u;

    u.onboundary = function (ev) {
      if (state.currentUtterance !== u) return;
      if (ev.name && ev.name !== 'word') return;
      var wi = wordIndexFromChar(s.text, ev.charIndex);
      highlightSentence(index, wi);
    };

    u.onend = function () {
      if (state.currentUtterance !== u) return;
      if (state.paused) return;
      speakFrom(index + 1);
    };

    u.onerror = function () {
      if (state.currentUtterance !== u) return;
      if (state.paused) return;
      speakFrom(index + 1);
    };

    try {
      window.speechSynthesis.speak(u);
    } catch (err) {
      speakFrom(index + 1);
    }
  }

  function play() {
    if (state.mode === 'mp3') {
      if (!state.audio) return;
      state.audio.playbackRate = state.rate;
      var playPromise = state.audio.play();
      state.playing = true;
      state.paused = false;
      setStatus('Playing narration');
      updateChrome();
      if (playPromise && playPromise.catch) {
        playPromise.catch(function () {
          state.playing = false;
          state.paused = false;
          setStatus('Unable to play audio');
          updateChrome();
        });
      }
      return;
    }
    if (!state.sentences.length) return;
    loadVoices();
    if (state.paused && !isIOS()) {
      try {
        window.speechSynthesis.resume();
        state.paused = false;
        state.playing = true;
        setStatus('Reading');
        updateChrome();
        return;
      } catch (e) {}
    }
    var start = (state.paused || state.playing) ? state.index : 0;
    if (!state.paused && !state.playing) start = 0;
    cancelSpeech();
    state.paused = false;
    speakFrom(start);
  }

  function pause() {
    if (state.mode === 'mp3') {
      if (!state.audio || !state.playing || state.paused) return;
      try { state.audio.pause(); } catch (e) {}
      state.playing = false;
      state.paused = true;
      setStatus('Paused');
      updateChrome();
      return;
    }
    if (!state.playing || state.paused) return;
    state.paused = true;
    state.playing = false;
    setStatus('Paused');
    if (isIOS()) {
      cancelSpeech();
    } else {
      try { window.speechSynthesis.pause(); } catch (e) { cancelSpeech(); }
    }
    // Keep highlight; treat as paused even if playing flag flipped
    state.playing = false;
    state.paused = true;
    updateChrome();
  }

  function stop(finished) {
    if (state.mode === 'mp3' && state.audio) {
      try {
        state.audio.pause();
        state.audio.currentTime = 0;
      } catch (e) {}
    }
    state.playing = false;
    state.paused = false;
    state.index = 0;
    lastScrollEl = null;
    if (state.mode !== 'mp3') cancelSpeech();
    clearHighlight();
    setStatus(finished ? 'Finished reading' : 'Stopped');
    updateProgress();
    updateChrome();
  }

  function togglePlay() {
    if (state.playing && !state.paused) pause();
    else play();
  }

  function setRate(rate) {
    var next = parseFloat(rate);
    if (GOLD_RATES.indexOf(next) === -1) next = 1;
    var changed = next !== state.rate;
    state.rate = next;
    if (state.mode === 'mp3' && state.audio) {
      state.audio.playbackRate = next;
      updateChrome();
      return;
    }
    updateChrome();
    if (changed && (state.playing || state.paused)) {
      var idx = state.index;
      cancelSpeech();
      state.paused = false;
      speakFrom(idx);
    }
  }

  function svg(html) {
    return '<svg class="bbj-listen-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">' + html + '</svg>';
  }

  function buildPlayer() {
    var wrap = document.createElement('div');
    wrap.className = 'bbj-listen';
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Listen to this page');
    wrap.setAttribute('data-bbj-listen', '1');

    var play = document.createElement('button');
    play.type = 'button';
    play.className = 'bbj-listen-play';
    play.setAttribute('aria-label', 'Listen to this page');
    play.setAttribute('aria-pressed', 'false');
    play.innerHTML = svg('<path d="M3 9v6h4l5 4V5L7 9H3zm10.5 3a3.5 3.5 0 0 0-1.5-2.89v5.78A3.5 3.5 0 0 0 13.5 12zm-1.5-7.17v1.54a6 6 0 0 1 0 11.26v1.54a7.5 7.5 0 0 0 0-14.34z"/>') +
      '<span class="bbj-listen-label">Listen</span>';
    play.addEventListener('click', function (e) {
      e.preventDefault();
      togglePlay();
    });

    var stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'bbj-listen-stop';
    stopBtn.setAttribute('aria-label', 'Stop reading');
    stopBtn.hidden = true;
    stopBtn.innerHTML = svg('<rect x="4" y="4" width="12" height="12" rx="1"/>') +
      '<span class="bbj-listen-label">Stop</span>';
    stopBtn.addEventListener('click', function (e) {
      e.preventDefault();
      stop(false);
    });

    var speeds = document.createElement('div');
    speeds.className = 'bbj-listen-speeds';
    speeds.setAttribute('role', 'group');
    speeds.setAttribute('aria-label', 'Reading speed');
    var speedBtns = [];
    GOLD_RATES.forEach(function (rate) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-rate', String(rate));
      b.setAttribute('aria-label', 'Reading speed ' + rate + ' times');
      b.setAttribute('aria-pressed', rate === state.rate ? 'true' : 'false');
      b.textContent = rate + '×';
      b.addEventListener('click', function (e) {
        e.preventDefault();
        setRate(rate);
      });
      speeds.appendChild(b);
      speedBtns.push(b);
    });

    var status = document.createElement('div');
    status.className = 'bbj-listen-status';
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');

    wrap.appendChild(play);
    wrap.appendChild(stopBtn);
    wrap.appendChild(speeds);
    wrap.appendChild(status);

    state.player = wrap;
    state.playBtn = play;
    state.stopBtn = stopBtn;
    state.speedBtns = speedBtns;
    state.statusEl = status;
    return wrap;
  }

  function setupSpeech(kind, placement) {
    if (!speechSupported()) {
      state.supported = false;
      return;
    }
    state.supported = true;
    state.mode = 'speech';
    loadVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
    var roots = collectRoots(kind).filter(Boolean);
    if (!roots.length) return;
    var sentences = buildSentences(roots);
    state.roots = roots;
    state.sentences = sentences;
    if (!sentences.length) return;
    insertPlayer(buildPlayer(), placement);
    updateChrome();
  }

  function setupMp3(audio, placement) {
    state.mode = 'mp3';
    state.supported = true;
    state.audio = audio;
    audio.preload = 'auto';
    audio.playbackRate = state.rate;
    audio.addEventListener('timeupdate', updateProgress);
    audio.addEventListener('loadedmetadata', updateProgress);
    audio.addEventListener('ended', function () { stop(true); });
    var player = buildPlayer();
    attachProgress(player);
    insertPlayer(player, placement);
    updateProgress();
    updateChrome();
  }

  function init() {
    if (state.inited) return state;
    state.inited = true;
    var kind = pageKind();
    if (kind !== 'blog-post') return state;
    var placement = findPlacement(kind);
    if (!placement) return state;

    var url = audioUrlForPage();
    if (url) {
      probeAudio(url, function (audio) {
        if (audio) setupMp3(audio, placement);
        else setupSpeech(kind, placement);
      });
      return state;
    }
    setupSpeech(kind, placement);
    return state;
  }

  var api = {
    init: init,
    play: play,
    pause: pause,
    stop: function () { stop(false); },
    setRate: setRate,
    splitSentences: splitSentences,
    wordIndexFromChar: wordIndexFromChar,
    highlightSentence: highlightSentence,
    pickVoice: pickVoice,
    getState: function () { return state; },
    clearHighlight: clearHighlight
  };

  root.BBJListen = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { init(); });
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : this);
