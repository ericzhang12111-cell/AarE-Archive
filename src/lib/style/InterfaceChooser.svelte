<script lang="ts">
  import { loadAppSettings } from '../settings/settingsStore.ts'
  import { loadStyleConfig } from './store.ts'
  import { interfaces, selectInterface } from './interfacePreference.ts'
  import RhinEBrand from './RhinEBrand.svelte'

  const zh = loadAppSettings().locale === 'zh'
  const theme = loadStyleConfig().theme
  const previews = {
    classic: {
      title: 'Classic',
      image: theme === 'dark'
        ? new URL('./classic-dark.webp', import.meta.url).href
        : new URL('./classic.webp', import.meta.url).href,
      description: zh ? '直角边框、细线分区与紧凑排版' : 'Square edges, fine rules and compact typography'
    },
    fusion: {
      title: 'Fusion',
      image: theme === 'dark'
        ? new URL('./fusion-dark.webp', import.meta.url).href
        : new URL('./fusion.webp', import.meta.url).href,
      description: zh ? '磨砂工具栏、圆角档案卡与轻动效' : 'Frosted tools, rounded cards and subtle motion'
    }
  }
</script>

<main class="chooser rhine-theme" class:is-dark={theme === 'dark'}>
  <div class="sheet">
    <header>
      <RhinEBrand {theme} />
      <span>{zh ? '界面' : 'INTERFACE'}</span>
    </header>
    <div class="intro">
      <h1>{zh ? '选择界面风格' : 'Choose your interface'}</h1>
      <p>{zh ? '两套界面共用同一媒体库，之后可在「风格棚」或「设置」中随时切换。' : 'Both use the same library. Switch anytime in STYLE or SETTINGS.'}</p>
    </div>
    <div class="options">
      {#each interfaces as style}
        {@const preview = previews[style]}
        <button type="button" onclick={() => selectInterface(style)}>
          <span class="preview"><img src={preview.image} alt="" width="1280" height="800" /></span>
          <span class="choice">
            <span><strong>{preview.title}</strong><span class="detail">{preview.description}</span></span>
            <span class="enter">{zh ? '使用' : 'Select'} <span aria-hidden="true">→</span></span>
          </span>
        </button>
      {/each}
    </div>
  </div>
</main>

<style>
  .chooser {
    height: 100dvh;
    overflow: auto;
    display: flex;
    padding: clamp(18px, 4.5vw, 84px);
    background: radial-gradient(90% 85% at 50% 0%, var(--rh-panel-hi), transparent), var(--rh-bg);
    color: var(--rh-fg);
    font-family: 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  }
  .sheet { width: min(100%, 1250px); margin: auto; }
  header, .choice { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  header { border-bottom: 1px solid var(--rh-hair); padding-bottom: 18px; }
  header > span { font: 600 11px var(--rh-font); letter-spacing: .16em; }
  header > span::before {
    content: ''; display: inline-block; width: 6px; height: 6px; background: var(--rh-accent);
    margin: 0 9px 1px 0;
  }
  .intro { margin: clamp(25px, 6vh, 72px) 0 clamp(20px, 4vh, 40px); }
  h1 { margin: 0; font-size: clamp(28px, 3vw, 44px); font-weight: 600; letter-spacing: -.035em; }
  p, .detail { color: var(--rh-fg-soft); font-size: 14px; line-height: 1.55; }
  p { margin: 10px 0 0; }
  .options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: clamp(16px, 2vw, 32px); }
  .options button {
    display: flex; flex-direction: column; padding: 0; overflow: hidden;
    color: inherit; background: var(--rh-panel); border: 1px solid var(--rh-hair);
    text-align: left; font: inherit; border-radius: 15px; cursor: pointer;
    box-shadow: 0 8px 24px #0000000b;
  }
  .preview { width: 100%; overflow: hidden; border-bottom: 1px solid var(--rh-hair); }
  .options img { display: block; width: 100%; height: auto; transform-origin: top right; }
  .choice { width: 100%; padding: clamp(15px, 1.65vw, 26px); }
  strong { font-size: 24px; letter-spacing: -.025em; font-weight: 600; }
  .detail { display: block; margin-top: 5px; font-size: 13px; }
  .enter {
    padding: 0 14px; height: 36px; flex-shrink: 0; display: flex; align-items: center; gap: 8px;
    font-size: 13px; font-weight: 600; background: var(--rh-well); border-radius: 18px;
  }
  .enter span { font-size: 17px; }
  button:focus-visible { outline: 2px solid var(--rh-accent); outline-offset: 3px; }
  button:is(:hover, :focus-visible) { border-color: var(--rh-accent); box-shadow: 0 10px 30px #0002; }
  button:is(:hover, :focus-visible) .enter { background: var(--rh-accent); color: var(--rh-on-accent); }
  @media (prefers-reduced-motion: no-preference) {
    button, .enter { transition: transform .2s, background-color .2s, border-color .2s, box-shadow .2s; }
    button:is(:hover, :focus-visible) { transform: translateY(-3px); }
    button:active { transform: scale(.99); }
    .preview img { transition: transform .4s cubic-bezier(.22,.76,.22,1); }
    button:is(:hover, :focus-visible) img { transform: scale(1.025); }
  }
  @media (max-width: 720px) {
    .options { grid-template-columns: 1fr; }
    header > span { display: none; }
  }
  @media (min-width: 721px) and (max-height: 750px) {
    .chooser { padding-block: 14px; }
    .sheet { max-width: max(740px, 148vh); }
    .intro { margin-block: 18px; }
    h1 { font-size: 28px; }
    .choice { padding: 12px 18px; }
  }
</style>
