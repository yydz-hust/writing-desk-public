'use strict';

// Page appearance, selected text and exported cards share the same original colours.
const PaperInk = (() => {
  const palettes = [
    ['米笺', '#f7f1e5', '#3d3128', '#8d4939', '#302b26', '#392e26'],
    ['白纸黑字', '#ffffff', '#000000', '#000000'],
    ['象牙', '#fff9ea', '#211e16', '#5c4e36', '#1c1a14', '#201d15'],
    ['素刊', '#fcfcfa', '#222528', '#575d61', '#1b1e21', '#202325'],
    ['雾蓝', '#e1eaf1', '#223b53', '#475d72', '#1b3247', '#20374e'],
    ['春水', '#dce8df', '#1a3830', '#486057', '#152f28', '#19352d'],
    ['胭脂', '#f3e1df', '#4b2d36', '#7e4b57', '#3d272e', '#462a33'],
    ['麦穗', '#ead9ae', '#3c2e1b', '#6d4d2f', '#312719', '#382b1a'],
    ['月白', '#e8edef', '#2e3b3f', '#4b656b', '#263237', '#2b373b'],
    ['藤信', '#eae4f1', '#3a2f46', '#675074', '#30283a', '#372c42'],
    ['杏茶', '#f3dfc9', '#462e24', '#7a4732', '#392720', '#422b22'],
    ['松烟', '#2b302e', '#efd7aa', '#d5b889', '#f4dfba', '#f1daaf'],
    ['夜航', '#262d47', '#e9e8fb', '#b3b4de', '#eeedfc', '#ebeafb'],
    ['黛青', '#234452', '#f7e5e5', '#d6b3b7', '#faeceb', '#f8e8e7'],
    ['漆朱', '#4e2933', '#f6e3cb', '#eec597', '#f9ebd8', '#f7e6cf'],
    ['远山', '#354337', '#e5ecd5', '#c5d6a6', '#edf2e1', '#e8eed9'],
    ['铅印', '#26282a', '#f1f0ea', '#cbcdc4', '#f6f5f0', '#f3f2ed']
  ].map(([name,paper,ink,accent,kinghwa=ink,huiwen=ink])=>({name,paper,ink,accent,kinghwa,huiwen,dark:brightness(paper)<brightness(ink)}));
  function brightness(hex) {
    const [r,g,b] = [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
    return 0.2126*r+0.7152*g+0.0722*b;
  }
  function fontInk(pair, font) {
    return font === 'kinghwa' || font === 'huiwen' ? pair[font] : pair.ink;
  }
  function updateSwatches(container, font) {
    for (const button of container.children) {
      const pair = palettes.find(p => p.paper === button.dataset.paper);
      const ink = fontInk(pair, font);
      button.dataset.ink = ink;
      button.style.setProperty('--card-ink', ink);
    }
  }
  function swatch(pair) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = pair.name;
    Object.assign(b.dataset,{paper:pair.paper,ink:pair.ink,accent:pair.accent});
    b.style.setProperty('--card-paper',pair.paper);
    b.style.setProperty('--card-ink',pair.ink);
    return b;
  }
  return {palettes,swatch,fontInk,updateSwatches};
})();
