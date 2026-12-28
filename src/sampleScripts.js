import { DEFAULT_SCRIPT_SETTINGS } from './utils.js';

export function buildStarterScripts() {
  const now = Date.now();
  return [
    {
      id: 'starter_zh_tw',
      title: '知識分享開場示範（繁體中文）',
      contentHtml: `
<h2>歡迎使用 CueFlow 提詞機</h2>
<p>[微笑] 哈囉大家好！今天我想用三分鐘，跟大家分享一個我最近學到、而且非常實用的高效習慣。</p>
<p>[停頓]</p>
<p>在開始之前，你可以試試看調整這個提詞機的<strong>捲動速度</strong>、<strong>字體大小</strong>，或者開啟上方工具列的<mark class="hl-cyan">語音跟讀</mark>模式——只要你開口說話，文字就會自動跟著你的節奏移動！</p>
<p>[換投影片 2]</p>
<p>錄影練習時，把文字放在靠近<strong>攝影機鏡頭</strong>的視線引導線位置，觀眾會覺得你全程都在<mark class="hl-amber">自然地看著他們的眼睛</mark>說話。</p>
<p>[放慢語速] 重點只有三個：保持放鬆、把每一句話當作跟朋友聊天、然後按下錄影多練習一次。</p>
<p>[停頓] [看鏡頭] 祝你錄製出很棒的知識分享影片！</p>
`.trim(),
      settings: {
        ...DEFAULT_SCRIPT_SETTINGS,
        speed: 44,
        fontSize: 44,
        speechLang: 'zh-TW',
      },
      createdAt: now - 1000,
      updatedAt: now - 1000,
    },
    {
      id: 'starter_en',
      title: 'Welcome Presentation Demo (English)',
      contentHtml: `
<h2>Welcome to CueFlow Teleprompter</h2>
<p>[SMILE] Hey everyone! Today I want to share a practical idea in under two minutes — straight into the camera, with zero ads and zero watermarks.</p>
<p>[PAUSE]</p>
<p>Notice how the <mark class="hl-cyan">eye-line focus bar</mark> keeps your gaze right near the lens while gently dimming the surrounding lines so you never lose your place.</p>
<p>[SLIDE 2]</p>
<p>You can adjust <strong>scroll speed</strong> live using the slider or arrow keys, press <strong>Space</strong> to pause anytime, or turn on <mark class="hl-amber">Voice Follow</mark> so the script glides along with your natural voice.</p>
<p>[SLOW DOWN] Ready to record a practice take? Turn on your camera, pick <strong>Overlay</strong> or <strong>Side-by-Side</strong>, hit Record, and share the watermark-free video with your friends!</p>
<p>[PAUSE] [LOOK AT LENS] Let's make your next knowledge-sharing talk effortless.</p>
`.trim(),
      settings: {
        ...DEFAULT_SCRIPT_SETTINGS,
        speed: 46,
        fontSize: 42,
        speechLang: 'en-US',
      },
      createdAt: now - 2000,
      updatedAt: now - 2000,
    },
  ];
}
