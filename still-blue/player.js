(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const assetDirectory = new URL("assets/", document.currentScript.src);
  const rows = Array.from(document.querySelectorAll(".track"));
  const tracks = rows.map(({ dataset }) => ({
    title: dataset.title,
    duration: Number(dataset.duration),
    video: dataset.youtube,
    appleId: dataset.appleId,
    sources: {
      vocal: { aac: dataset.src, flac: dataset.flac },
      instrumental: { aac: dataset.offVocal, flac: dataset.offFlac },
    },
  }));
  const audio = byId("audio");
  const seek = byId("seek");
  const backArt = byId("back-art");
  const playButtons = [byId("hero-play"), byId("play"), byId("disc-play")];
  const artButtons = [byId("art-toggle"), byId("cover-toggle")];
  const languageButtons = document.querySelectorAll(".languages button");
  const languageKey = "shinycolors.language";
  const touchOnly = matchMedia("(hover: none)");
  const dialog = byId("source-dialog");
  const mixButtons = Array.from(dialog.querySelectorAll("[data-mix]"));
  const localFiles = new Map();
  let index = rows.findIndex((row) => row.hasAttribute("aria-current"));
  let preferredSource = "vocal";
  let albumFormat = "aac";
  let mode = "idle";
  let session = 0;
  let playing = false;
  let pending = false;
  let wantPlay = false;
  let scrubbing = false;
  let position = 0;
  let duration = tracks[index].duration;
  let level = 80;
  let lastVolume = 80;
  let repeatOne = false;
  let shuffled = false;
  let shuffleBag = [];
  let showBack = false;
  let backReady = false;
  let player;
  let videoReady = false;
  let readyTimeout;
  let clock;
  let nativeEvents;
  let apiPromise;
  let noticeTimer;

  function preferredLanguage() {
    try {
      const saved = localStorage.getItem(languageKey);
      if (saved === "ja" || saved === "zh-CN") return saved;
    } catch { /* Storage can be disabled in an embedded browser. */ }
    return navigator.language.startsWith("ja") ? "ja" : "zh-CN";
  }

  function localize(zh, ja) {
    return document.documentElement.lang === "ja" ? ja : zh;
  }

  // Keep both strings for messages that can stay visible across a language switch.
  function setText(node, zh, ja) {
    node.dataset.zh = zh;
    node.dataset.ja = ja;
    node.textContent = localize(zh, ja);
  }

  function setLanguage(language) {
    document.documentElement.lang = language;
    languageButtons.forEach((button) => {
      button.setAttribute("aria-pressed", String(button.lang === language));
    });
    document.querySelectorAll("[data-ja]").forEach((node) => {
      node.dataset.zh ??= node.textContent;
      node.textContent = localize(node.dataset.zh, node.dataset.ja);
    });
    document.querySelectorAll("[data-ja-label]").forEach((node) => {
      node.dataset.zhLabel ??= node.getAttribute("aria-label");
      const label = localize(node.dataset.zhLabel, node.dataset.jaLabel);
      node.setAttribute("aria-label", label);
      if (node.hasAttribute("title")) node.title = label;
    });
    document.querySelectorAll("[data-ja-alt]").forEach((image) => {
      image.dataset.zhAlt ??= image.alt;
      image.alt = localize(image.dataset.zhAlt, image.dataset.jaAlt);
    });
    updatePlaybackLabels();
    updateArt();
    updateMuteLabel();
    if (videoReady) updateVideoTitle();
  }

  function time(seconds) {
    const n = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
    return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
  }

  function notice(zh, ja) {
    clearTimeout(noticeTimer);
    setText(byId("notice"), zh, ja);
    noticeTimer = setTimeout(() => setText(byId("notice"), "", ""), 4600);
  }

  function clockAt(value, length = duration) {
    if (Number.isFinite(length) && length > 0) duration = length;
    position = Math.min(duration, Math.max(0, Number(value) || 0));
    if (scrubbing) return;
    seek.max = String(duration);
    seek.value = String(position);
    seek.style.setProperty("--fill", (duration ? position / duration * 100 : 0) + "%");
    seek.setAttribute("aria-valuetext", time(position) + " / " + time(duration));
    byId("elapsed").textContent = time(position);
    byId("duration").textContent = time(duration);
  }

  function updatePlaybackLabels() {
    const play = localize("播放", "再生");
    const verb = pending ? localize("取消加载", "読み込みをキャンセル") : playing ? localize("暂停", "一時停止") : play;
    byId("hero-play").lastElementChild.textContent = pending ? localize("连接中", "接続中") : verb;
    playButtons.forEach((button) => {
      button.setAttribute("aria-label", verb + " " + tracks[index].title);
      button.title = verb;
    });
    rows.forEach((row, i) => {
      row.setAttribute("aria-label", (i === index ? verb : play) + " " + tracks[i].title);
    });
  }

  function transport(isPlaying, isPending = false) {
    playing = isPlaying;
    pending = isPending;
    document.body.classList.toggle("is-playing", playing);
    document.body.classList.toggle("is-loading", pending);
    const icon = playing ? "icon i-pause" : "icon i-play";
    byId("play").firstElementChild.className = icon;
    byId("hero-play").firstElementChild.className = icon;
    updatePlaybackLabels();
    clearInterval(clock);
    if (playing && mode === "video" && videoReady) {
      clock = setInterval(() => clockAt(player.getCurrentTime(), player.getDuration()), 300);
    }
    if ("mediaSession" in navigator && mode === "native") {
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    }
  }

  function currentSource() {
    if (preferredSource === "local" && !localFiles.has(index)) return "vocal";
    return preferredSource;
  }

  function playingTitle() {
    return tracks[index].title + (currentSource() === "instrumental" ? " (Off Vocal)" : "");
  }

  function selectTrack(nextIndex) {
    index = nextIndex;
    const track = tracks[index];
    const source = currentSource();
    rows.forEach((row, i) => {
      row.classList.toggle("selected", i === index);
      if (i === index) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    byId("now-title").textContent = playingTitle();
    byId("source-song").textContent = track.title;
    mixButtons.forEach((button) => {
      const { mix, format } = button.dataset;
      button.disabled = !track.sources[mix][format];
      button.setAttribute("aria-pressed", String(source === mix && albumFormat === format));
    });
    byId("video-page").href = "https://www.youtube.com/watch?v=" + track.video;
    byId("apple-link").href = "https://music.apple.com/jp/album/1734552092?i=" + track.appleId;
    document.title = playingTitle() + " · Straylight";
    clockAt(0, track.duration);
    transport(false);
  }

  function preloadBackArt() {
    if (!backArt.hasAttribute("src")) backArt.src = new URL("reverse.webp", assetDirectory).href;
  }

  function updateArt() {
    const visible = showBack && backReady;
    const waiting = showBack && !backReady;
    const label = visible ? localize("查看封面", "表を見る") : localize("查看封底", "裏を見る");
    const action = waiting ? localize("取消加载封底", "裏面の読み込みをキャンセル") : label;
    byId("sleeve").classList.toggle("is-back", visible);
    document.querySelector(".sleeve .front").setAttribute("aria-hidden", String(visible));
    document.querySelector(".sleeve .back").setAttribute("aria-hidden", String(!visible));
    byId("art-toggle").lastElementChild.textContent = waiting ? localize("加载中…", "読込中…") : label;
    artButtons.forEach((button) => {
      button.title = action;
      button.setAttribute("aria-label", action);
      button.setAttribute("aria-pressed", String(visible));
      button.setAttribute("aria-busy", String(waiting));
    });
  }

  function toggleArt() {
    showBack = !showBack;
    if (showBack && !backReady) {
      backArt.fetchPriority = "high";
      preloadBackArt();
    }
    updateArt();
  }

  function updateVideoTitle() {
    player.getIframe().title = tracks[index].title + " — Straylight " + localize("官方音源", "公式音源");
  }

  function showVideo() {
    byId("video-pane").hidden = false;
    byId("library").classList.add("with-video");
    setText(byId("video-note"), "正在连接官方音源…", "公式音源に接続中…");
  }

  function revealVideo() {
    const pane = byId("video-pane");
    const rect = pane.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > byId("play").closest(".dock").getBoundingClientRect().top) {
      pane.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
  }

  function stopSession() {
    session++;
    wantPlay = false;
    scrubbing = false;
    clearTimeout(readyTimeout);
    clearInterval(clock);
    nativeEvents?.abort();
    if (mode === "native") {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
    }
    mode = "idle";
    videoReady = false;
    if (player) { player.destroy(); player = undefined; }
    byId("video-frame").replaceChildren();
    byId("video-pane").hidden = true;
    byId("library").classList.remove("with-video");
    seek.disabled = true;
    transport(false);
  }

  function openSources() {
    if (!dialog.open) dialog.showModal();
  }

  function failVideo(id) {
    if (id !== session) return;
    stopSession();
    mode = "error";
    showVideo();
    setText(byId("video-note"), "也可以在 Apple Music 打开这首歌。", "Apple Music でもこの曲を開けます。");
    const panel = document.createElement("div");
    panel.className = "video-fallback";
    const message = document.createElement("p");
    setText(message, "当前网络或地区暂时无法播放此视频。", "現在のネットワークまたは地域ではこの動画を再生できません。");
    const choose = document.createElement("button");
    choose.type = "button";
    setText(choose, "选择其他音源", "別の音源を選択");
    choose.addEventListener("click", openSources);
    panel.append(message, choose);
    byId("video-frame").replaceChildren(panel);
    notice("官方音源暂时不可用，可在「音源」中选择其他方式。", "公式音源を再生できません。「音源」から別の音源を選べます。");
  }

  function youtubeAPI() {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (apiPromise) return apiPromise;
    apiPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const fail = () => {
        clearTimeout(timeout);
        apiPromise = undefined;
        script.remove();
        reject(new Error("YouTube API unavailable"));
      };
      const timeout = setTimeout(fail, 11000);
      window.onYouTubeIframeAPIReady = () => { clearTimeout(timeout); resolve(window.YT); };
      script.addEventListener("error", fail, { once: true });
      script.src = "https://www.youtube.com/iframe_api";
      document.head.append(script);
    });
    return apiPromise;
  }

  async function startVideo(id) {
    mode = "video";
    showVideo();
    const frame = byId("video-frame");
    const slot = document.createElement("div");
    frame.replaceChildren(slot);
    try {
      const YT = await youtubeAPI();
      if (id !== session) return;
      readyTimeout = setTimeout(() => failVideo(id), 12000);
      const vars = { playsinline: 1, controls: 1, rel: 0 };
      if (/^https?:$/.test(location.protocol)) vars.origin = location.origin;
      player = new YT.Player(slot, {
        host: "https://www.youtube-nocookie.com",
        videoId: tracks[index].video,
        width: "100%", height: "100%",
        playerVars: vars,
        events: {
          onReady(event) {
            if (id !== session) return;
            clearTimeout(readyTimeout);
            videoReady = true;
            seek.disabled = false;
            updateVideoTitle();
            if (!touchOnly.matches) event.target.setVolume(level);
            setText(byId("video-note"), "官方音源 · 可直接点视频播放", "公式音源 · 動画をタップして再生");
            if (wantPlay) {
              event.target.playVideo();
              readyTimeout = setTimeout(() => {
                if (id !== session || playing) return;
                transport(false);
                setText(byId("video-note"), "请点视频内的播放键开始收听", "動画内の再生ボタンを押してください");
                revealVideo();
              }, 4200);
            } else transport(false);
          },
          onStateChange(event) {
            if (id !== session) return;
            switch (event.data) {
              case YT.PlayerState.PLAYING:
                clearTimeout(readyTimeout);
                wantPlay = true;
                seek.disabled = false;
                setText(byId("video-note"), "正在播放 · 官方音源", "再生中 · 公式音源");
                clockAt(event.target.getCurrentTime(), event.target.getDuration());
                transport(true);
                break;
              case YT.PlayerState.PAUSED:
                clearTimeout(readyTimeout);
                wantPlay = false;
                setText(byId("video-note"), "已暂停 · 官方音源", "一時停止中 · 公式音源");
                transport(false);
                clockAt(event.target.getCurrentTime(), event.target.getDuration());
                break;
              case YT.PlayerState.ENDED:
                finishTrack();
                break;
            }
          },
          onAutoplayBlocked() {
            if (id !== session) return;
            wantPlay = false;
            transport(false);
            setText(byId("video-note"), "请点视频内的播放键开始收听", "動画内の再生ボタンを押してください");
            revealVideo();
          },
          onError() { failVideo(id); },
        },
      });
    } catch { failVideo(id); }
  }

  function mediaKeys() {
    if (!("mediaSession" in navigator) || !window.MediaMetadata) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: playingTitle(), artist: "Straylight", album: "CANVAS 05",
      artwork: [{ src: new URL("canvas-05.webp", assetDirectory).href, sizes: "1100x1100", type: "image/webp" }],
    });
    const actions = {
      play: () => { if (!playing) togglePlay(); },
      pause: () => { if (playing) togglePlay(); },
      previoustrack: previousTrack,
      nexttrack: () => advance(false),
    };
    for (const [name, callback] of Object.entries(actions)) {
      try { navigator.mediaSession.setActionHandler(name, callback); } catch { /* Optional OS action. */ }
    }
  }

  function tryNativePlay(id) {
    wantPlay = true;
    transport(false, true);
    audio.play().catch((error) => {
      if (id !== session || error.name === "AbortError") return;
      wantPlay = false;
      transport(false);
      if (error.name === "NotAllowedError") notice("请再点一次播放。", "もう一度再生ボタンを押してください。");
      else notice("这个音频无法解码，可以在「音源」中更换文件。", "この音声を再生できません。「音源」から別のファイルを選べます。");
    });
  }

  function startNative(id, src, offset) {
    mode = "native";
    nativeEvents = new AbortController();
    const options = { signal: nativeEvents.signal };
    audio.addEventListener("loadedmetadata", () => {
      seek.disabled = !Number.isFinite(audio.duration);
      if (offset > 0 && offset < audio.duration) audio.currentTime = offset;
      clockAt(audio.currentTime, audio.duration);
    }, options);
    audio.addEventListener("timeupdate", () => clockAt(audio.currentTime, audio.duration), options);
    audio.addEventListener("playing", () => { wantPlay = true; transport(true); }, options);
    audio.addEventListener("pause", () => { if (!audio.ended) { wantPlay = false; transport(false); } }, options);
    audio.addEventListener("ended", finishTrack, options);
    audio.addEventListener("error", () => {
      wantPlay = false;
      seek.disabled = true;
      transport(false);
      notice("音频暂时无法播放，可以在「音源」中更换文件或使用官方音源。", "音声を再生できません。「音源」から別のファイルか公式音源を選べます。");
    }, options);
    if (!touchOnly.matches) audio.volume = level / 100;
    audio.src = src;
    mediaKeys();
    tryNativePlay(id);
  }

  function start(nextIndex, offset = 0) {
    stopSession();
    selectTrack(nextIndex);
    wantPlay = true;
    transport(false, true);
    const source = currentSource();
    const src = source === "local" ? localFiles.get(index) : tracks[index].sources[source]?.[albumFormat];
    if (src) startNative(session, src, offset);
    else startVideo(session);
  }

  function togglePlay() {
    if (mode === "idle" || mode === "error") { start(index); return; }
    if (playing || pending) {
      wantPlay = false;
      if (mode === "native") audio.pause();
      else if (videoReady) player.pauseVideo();
      else stopSession();
      transport(false);
      return;
    }
    wantPlay = true;
    if (mode === "native") tryNativePlay(session);
    else if (videoReady) {
      if (position >= duration - .15) player.seekTo(0, true);
      player.playVideo();
    } else start(index);
  }

  function freshShuffle() {
    const rest = tracks.map((_, i) => i).filter((i) => i !== index);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    return rest;
  }

  function advance(auto) {
    if (shuffled) {
      if (!shuffleBag.length) {
        if (auto) return;
        shuffleBag = freshShuffle();
      }
      start(shuffleBag.shift());
    } else if (index + 1 < tracks.length || !auto) {
      start((index + 1) % tracks.length);
    }
  }

  function finishTrack() {
    wantPlay = false;
    transport(false);
    clockAt(duration);
    if (repeatOne) start(index);
    else advance(true);
  }

  function seekTo(seconds) {
    if (mode === "native" && Number.isFinite(audio.duration)) audio.currentTime = seconds;
    else if (mode === "video" && videoReady) player.seekTo(seconds, true);
    clockAt(seconds);
  }

  function previousTrack() {
    if (position > 3 && !seek.disabled) seekTo(0);
    else { start((index - 1 + tracks.length) % tracks.length); if (shuffled) shuffleBag = freshShuffle(); }
  }

  function updateMuteLabel() {
    const label = level ? localize("静音", "ミュート") : localize("取消静音", "ミュートを解除");
    byId("mute").setAttribute("aria-label", label);
    byId("mute").title = label;
  }

  function volume(value) {
    level = Number(value);
    byId("volume").value = String(level);
    byId("volume").style.setProperty("--fill", level + "%");
    byId("mute").firstElementChild.className = "icon " + (level ? "i-volume" : "i-muted");
    updateMuteLabel();
    audio.volume = level / 100;
    if (mode === "video" && videoReady) { player.unMute(); player.setVolume(level); }
  }

  rows.forEach((row, i) => row.addEventListener("click", () => {
    if (i === index) togglePlay();
    else { start(i); if (shuffled) shuffleBag = freshShuffle(); }
  }));
  languageButtons.forEach((button) => button.addEventListener("click", () => {
    setLanguage(button.lang);
    try { localStorage.setItem(languageKey, button.lang); } catch { /* Use the in-page selection. */ }
  }));
  playButtons.forEach((button) => button.addEventListener("click", togglePlay));
  byId("previous").addEventListener("click", previousTrack);
  byId("next").addEventListener("click", () => advance(false));
  byId("shuffle").addEventListener("click", (event) => {
    shuffled = !shuffled;
    shuffleBag = shuffled ? freshShuffle() : [];
    event.currentTarget.setAttribute("aria-pressed", String(shuffled));
  });
  byId("repeat").addEventListener("click", (event) => {
    repeatOne = !repeatOne;
    event.currentTarget.setAttribute("aria-pressed", String(repeatOne));
  });
  seek.addEventListener("input", () => {
    scrubbing = true;
    byId("elapsed").textContent = time(Number(seek.value));
    seek.style.setProperty("--fill", Number(seek.value) / duration * 100 + "%");
  });
  seek.addEventListener("change", () => { scrubbing = false; seekTo(Number(seek.value)); });
  seek.addEventListener("pointercancel", () => { scrubbing = false; clockAt(position); });
  byId("volume").addEventListener("input", (event) => volume(event.target.value));
  byId("mute").addEventListener("click", () => {
    if (level) { lastVolume = level; volume(0); } else volume(lastVolume || 80);
  });
  artButtons.forEach((button) => button.addEventListener("click", toggleArt));
  backArt.addEventListener("load", async () => {
    if (backArt.decode) await backArt.decode().catch(() => {});
    backReady = backArt.naturalWidth > 0;
    updateArt();
  });
  backArt.addEventListener("error", () => {
    backArt.removeAttribute("src");
    if (!showBack) return;
    showBack = false;
    updateArt();
    notice("封底未能加载，轻点封面重试。", "裏面を読み込めませんでした。ジャケットをタップして再試行してください。");
  });
  window.addEventListener("load", preloadBackArt, { once: true });
  byId("close-video").addEventListener("click", () => {
    stopSession();
    clockAt(0, tracks[index].duration);
    byId("hero-play").focus({ preventScroll: true });
  });
  byId("sources").addEventListener("click", openSources);
  byId("close-dialog").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  mixButtons.forEach((button) => button.addEventListener("click", () => {
    const { mix, format } = button.dataset;
    dialog.close();
    if (mode === "native" && currentSource() === mix && albumFormat === format && !audio.error) {
      if (!playing && !pending) togglePlay();
      return;
    }
    const offset = mode === "native" && currentSource() !== "local" && !audio.ended ? audio.currentTime : 0;
    preferredSource = mix;
    albumFormat = format;
    start(index, offset);
  }));
  byId("use-official").addEventListener("click", () => {
    preferredSource = "youtube";
    dialog.close();
    start(index);
  });
  byId("choose-file").addEventListener("click", () => {
    byId("audio-file").dataset.forTrack = String(index);
    byId("audio-file").value = "";
    byId("audio-file").click();
  });
  byId("audio-file").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const i = Number(event.target.dataset.forTrack);
    const old = localFiles.get(i);
    localFiles.set(i, URL.createObjectURL(file));
    preferredSource = "local";
    dialog.close();
    start(i);
    if (old) URL.revokeObjectURL(old);
    notice("正在使用本机音频 · " + file.name, "端末の音声ファイル · " + file.name);
  });
  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || event.repeat || event.altKey || event.ctrlKey || event.metaKey || dialog.open) return;
    if (event.target !== document.body && event.target !== document.documentElement) return;
    event.preventDefault(); togglePlay();
  });
  setLanguage(preferredLanguage());
  selectTrack(index);
})();
