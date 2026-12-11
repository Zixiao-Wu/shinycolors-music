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
  let backVisible = false;
  let player;
  let videoReady = false;
  let readyTimeout;
  let clock;
  let nativeEvents;
  let apiPromise;
  let noticeTimer;

  function time(seconds) {
    const n = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
    return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
  }

  function notice(text) {
    clearTimeout(noticeTimer);
    byId("notice").textContent = text;
    noticeTimer = setTimeout(() => { byId("notice").textContent = ""; }, 4600);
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

  function transport(isPlaying, isPending = false) {
    playing = isPlaying;
    pending = isPending;
    document.body.classList.toggle("is-playing", playing);
    document.body.classList.toggle("is-loading", pending);
    const verb = pending ? "取消加载" : playing ? "暂停" : "播放";
    const icon = playing ? "icon i-pause" : "icon i-play";
    byId("play").firstElementChild.className = icon;
    byId("hero-play").firstElementChild.className = icon;
    byId("hero-play").lastElementChild.textContent = pending ? "连接中" : verb;
    [byId("hero-play"), byId("play")].forEach((btn) => {
      btn.setAttribute("aria-label", verb + " " + tracks[index].title);
      btn.title = verb;
    });
    rows[index].setAttribute("aria-label", verb + " " + tracks[index].title);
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
      row.setAttribute("aria-label", "播放 " + tracks[i].title);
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
    document.title = playingTitle() + " · Straylight — Still blue";
    clockAt(0, track.duration);
    transport(false);
  }

  function updateArtLabel() {
    byId("art-toggle").lastElementChild.textContent = backVisible ? "查看封面" : "查看封底";
    byId("art-toggle").setAttribute("aria-pressed", String(backVisible));
  }

  function showVideo() {
    byId("video-pane").hidden = false;
    byId("library").classList.add("with-video");
    byId("video-note").textContent = "正在连接官方音源…";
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
    byId("video-note").textContent = "也可以在 Apple Music 打开这首歌。";
    const panel = document.createElement("div");
    panel.className = "video-fallback";
    const message = document.createElement("p");
    message.textContent = "当前网络或地区暂时无法播放此视频。";
    const choose = document.createElement("button");
    choose.type = "button";
    choose.textContent = "选择其他音源";
    choose.addEventListener("click", openSources);
    panel.append(message, choose);
    byId("video-frame").replaceChildren(panel);
    notice("官方音源暂时不可用，可在「音源」中选择其他方式。");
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
            event.target.getIframe().title = tracks[index].title + " — Straylight 官方音源";
            event.target.setVolume(level);
            byId("video-note").textContent = "官方音源 · 可直接点视频播放";
            if (wantPlay) {
              event.target.playVideo();
              readyTimeout = setTimeout(() => {
                if (id !== session || playing) return;
                transport(false);
                byId("video-note").textContent = "请点视频内的播放键开始收听";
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
                byId("video-note").textContent = "正在播放 · 官方音源";
                clockAt(event.target.getCurrentTime(), event.target.getDuration());
                transport(true);
                break;
              case YT.PlayerState.PAUSED:
                clearTimeout(readyTimeout);
                wantPlay = false;
                byId("video-note").textContent = "已暂停 · 官方音源";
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
            byId("video-note").textContent = "请点视频内的播放键开始收听";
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
      notice(error.name === "NotAllowedError" ? "请再点一次播放。" : "这个音频无法解码，可以在「音源」中更换文件。");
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
      notice("音频暂时无法播放，可以在「音源」中更换文件或使用官方音源。");
    }, options);
    audio.volume = level / 100;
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

  function volume(value) {
    level = Number(value);
    byId("volume").value = String(level);
    byId("volume").style.setProperty("--fill", level + "%");
    byId("mute").firstElementChild.className = "icon " + (level ? "i-volume" : "i-muted");
    byId("mute").setAttribute("aria-label", level ? "静音" : "取消静音");
    byId("mute").title = level ? "静音" : "取消静音";
    audio.volume = level / 100;
    if (mode === "video" && videoReady) { player.unMute(); player.setVolume(level); }
  }

  rows.forEach((row, i) => row.addEventListener("click", () => {
    if (i === index) togglePlay();
    else { start(i); if (shuffled) shuffleBag = freshShuffle(); }
  }));
  byId("play").addEventListener("click", togglePlay);
  byId("hero-play").addEventListener("click", togglePlay);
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
  byId("art-toggle").addEventListener("click", () => {
    backVisible = !backVisible;
    const backArt = byId("back-art");
    if (backVisible && !backArt.src) backArt.src = new URL("reverse.webp", assetDirectory).href;
    byId("sleeve").classList.toggle("is-back", backVisible);
    document.querySelector(".sleeve .front").setAttribute("aria-hidden", String(backVisible));
    document.querySelector(".sleeve .back").setAttribute("aria-hidden", String(!backVisible));
    updateArtLabel();
  });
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
    notice("正在使用本机音频 · " + file.name);
  });
  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || event.repeat || event.altKey || event.ctrlKey || event.metaKey || dialog.open) return;
    if (event.target !== document.body && event.target !== document.documentElement) return;
    event.preventDefault(); togglePlay();
  });
  selectTrack(index);
})();
