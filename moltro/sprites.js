// Moltro (folder) sprites: 24x22 pixel grids + animation frame lists. Drawn in the terminal with half blocks.
const W=24,H=22;
const blank=()=>Array.from({length:H},()=>Array(W).fill("."));
const put=(g,r,c,ch)=>{ if(r>=0&&r<H&&c>=0&&c<W&&ch!==".") g[r][c]=ch; };
const set=(g,pts)=>pts.forEach(([r,c,ch])=>put(g,r,c,ch));
const stamp=(g,rows,r0,c0)=>rows.forEach((row,i)=>[...row].forEach((ch,j)=>put(g,r0+i,c0+j,ch)));
const shift=(g,dr,dc)=>{ const n=blank(); g.forEach((row,r)=>row.forEach((ch,c)=>put(n,r+dr,c+dc,ch))); return n; };

/* ---------------- FOLDER ---------------- */
const FPAL={
  O:"#5e3d17", B:"#c48d3c", F:"#ebb865", L:"#f8d892", D:"#d29c4b",   // folder outline / back / front / light / shade
  I:"#8c826b", W:"#fbf8ef", S:"#ddd5c2", T:"#9ea6b6", t:"#c7ccd6",    // paper outline / white / shade / text / faint text
  k:"#24170b", w:"#ffffff", b:"#f4917c", n:"#6b3410",
  c:"#4cc3ff", C:"#dff5ff", R:"#ff3b4e", Y:"#ffe27a", M:"#6c7488",
};
const BACK=[
  ".OOOOOO.............",
  "OBBBBBBO............",
  "OBBBBBBBOOOOOOOOOOOO",
  "OBBBBBBBBBBBBBBBBBBO",
  "OBBBBBBBBBBBBBBBBBBO",
];
const FRONT=[
  "OOOOOOOOOOOOOOOOOOOO",
  "OLLLLLLLLLLLLLLLLLLO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "OFFFFFFFFFFFFFFFFFFO",
  "ODDDDDDDDDDDDDDDDDDO",
  "ODDDDDDDDDDDDDDDDDDO",
  "OOOOOOOOOOOOOOOOOOOO",
];
// paper tucked in the folder, top edge at row `top` (front panel hides rows 7+)
function tuckedPaper(g,top,c0=5,c1=18){
  for(let r=top;r<=8;r++) for(let c=c0;c<=c1;c++){
    const edge=r===top||c===c0||c===c1;
    put(g,r,c,edge?"I":"W");
  }
  for(let r=top+2;r<=8;r+=2) for(let c=c0+2;c<=c1-3;c++) put(g,r,c,"t");
}
const FACES={
  idle:[[10,7,"k"],[10,8,"w"],[11,7,"k"],[11,8,"k"],[10,15,"k"],[10,16,"w"],[11,15,"k"],[11,16,"k"],
        [12,10,"n"],[12,13,"n"],[13,11,"n"],[13,12,"n"]],
  blink:[[11,7,"k"],[11,8,"k"],[11,15,"k"],[11,16,"k"],[12,10,"n"],[12,13,"n"],[13,11,"n"],[13,12,"n"]],
  up:   [[9,7,"k"],[9,8,"w"],[10,7,"k"],[10,8,"k"],[9,15,"k"],[9,16,"w"],[10,15,"k"],[10,16,"k"],
         [12,11,"n"],[12,12,"n"],[13,11,"n"],[13,12,"n"]],
  happy:[[11,6,"k"],[10,7,"k"],[10,8,"k"],[11,9,"k"],[11,14,"k"],[10,15,"k"],[10,16,"k"],[11,17,"k"],
         [12,10,"n"],[12,11,"n"],[12,12,"n"],[12,13,"n"],[13,10,"n"],[13,11,"b"],[13,12,"b"],[13,13,"n"],[14,11,"n"],[14,12,"n"]],
  error:[[9,6,"k"],[9,8,"k"],[10,7,"k"],[11,6,"k"],[11,8,"k"],[9,15,"k"],[9,17,"k"],[10,16,"k"],[11,15,"k"],[11,17,"k"],
         [13,9,"n"],[12,10,"n"],[13,11,"n"],[12,12,"n"],[13,13,"n"],[12,14,"n"]],
};
const BLUSH=[[12,6,"b"],[12,7,"b"],[12,16,"b"],[12,17,"b"]];
function folder({face="idle",paper=5,feet=true}={}){
  const g=blank();
  stamp(g,BACK,2,2);
  if(paper!==null) tuckedPaper(g,paper);
  stamp(g,FRONT,7,2);
  if(feet) set(g,[[19,6,"O"],[19,7,"O"],[19,16,"O"],[19,17,"O"]]);
  if(face!=="error") set(g,BLUSH);
  set(g,FACES[face]);
  return g;
}
// the character as a single sheet of paper, reading downward
const LINES=[9,6,10,4,8,7];
let GAP=2; // pixel rows from one text line to the next (4 for the whole-cell fallback, so lines don't merge)
function sheet({scroll=0,face="read",sparkle=false}={}){
  const g=blank(), c0=5,c1=18,r0=1,r1=20;
  for(let r=r0;r<=r1;r++) for(let c=c0;c<=c1;c++)
    put(g,r,c,(r===r0||r===r1||c===c0||c===c1)?"I":"W");
  // dog-eared top-right corner
  [[1,16],[1,17],[1,18],[2,17],[2,18],[3,18]].forEach(([r,c])=>g[r][c]=".");
  set(g,[[2,16,"I"],[3,17,"I"],[1,15,"I"],[2,15,"S"],[3,15,"S"],[3,16,"S"],[4,15,"I"],[4,16,"I"],[4,17,"I"]]);
  // face: eyes looking down at the text
  if(face==="read") set(g,[[5,8,"k"],[5,9,"k"],[6,8,"k"],[6,9,"k"],[5,12,"k"],[5,13,"k"],[6,12,"k"],[6,13,"k"],[7,7,"b"],[7,14,"b"],[7,10,"n"],[7,11,"n"]]);
  if(face==="closed") set(g,[[6,8,"k"],[6,9,"k"],[6,12,"k"],[6,13,"k"],[7,7,"b"],[7,14,"b"],[7,10,"n"],[7,11,"n"]]);
  // scrolling text lines, rows 9..19
  for(let r=9;r<=19;r++){
    const i=r+scroll;
    if(i%GAP===0){ const len=LINES[(i/GAP)%LINES.length]; for(let c=7;c<7+len;c++) put(g,r,c,"T"); }
  }
  // scrollbar: track + thumb moving down
  for(let r=9;r<=19;r++) put(g,r,17,"S");
  const step=Math.round(scroll*2/GAP)%12, thumb=9+Math.floor(step*8/12); for(let r=thumb;r<thumb+3&&r<=19;r++) put(g,r,17,"M");
  if(sparkle) set(g,[[0,3,"Y"],[1,2,"Y"],[1,4,"Y"],[2,3,"Y"],[9,21,"Y"],[8,21,"Y"],[10,21,"Y"],[9,20,"Y"],[9,22,"Y"],[19,2,"Y"],[18,3,"Y"],[20,3,"Y"]]);
  return g;
}
// error: papers jam out of the folder at odd angles, red alert, sweat drop
function jam(dx,flyRow){
  const g=folder({face:"error",paper:null});
  // two crooked sheets sticking out the top
  const a=["II.....","IWWI...","IWtWWI.","IWWtWWI",".IWWWWI","..IWWWI"];
  const b=[".....II","...IWWI",".IWWtWI","IWWtWWI","IWWWWI.","IWWWI.."];
  stamp(g,a,1,4); stamp(g,b,2,13);
  stamp(g,FRONT.slice(0,1),7,2); // re-draw front lip over them
  // a loose page flying off to the side
  stamp(g,["IIII","IWtI","IIII"],flyRow,19);
  // alert mark + sweat drop
  set(g,[[0,1,"R"],[0,2,"R"],[1,1,"R"],[1,2,"R"],[2,1,"R"],[2,2,"R"],[4,1,"R"],[4,2,"R"]]);
  set(g,[[8,19,"C"],[9,19,"c"],[10,18,"c"],[10,19,"c"]]);
  return shift(g,0,dx);
}

// thinking/done transition: sheet stays put while the folder slides down off it (dy grows) or back up (dy shrinks)
function pulled(dy,folderFace="up",sheetFace="closed"){
  const g=blank();
  stamp(g,BACK,2+dy,2);
  // the page is still inside the folder below its bottom edge, so never draw it past row 18+dy
  sheet({face:sheetFace}).forEach((row,r)=>{ if(r<=18+dy) row.forEach((ch,c)=>put(g,r,c,ch)); });
  stamp(g,FRONT,7+dy,2);
  set(g,[[19,6,"O"],[19,7,"O"],[19,16,"O"],[19,17,"O"]].map(([r,c,ch])=>[r+dy,c,ch]));
  set(g,[...BLUSH,...FACES[folderFace]].map(([r,c,ch])=>[r+dy,c,ch]));
  return g;
}
const EASE=[1,2,4,6,9,12,15,18,21];
// error v2: the shredder. paper gets sucked down into the folder and comes out the bottom in strips
FACES.shock=[[9,7,"k"],[9,8,"w"],[10,7,"k"],[10,8,"k"],[9,15,"k"],[9,16,"w"],[10,15,"k"],[10,16,"k"],[12,11,"n"],[12,12,"n"],[13,11,"n"],[13,12,"n"]];
FACES.sad=[[10,8,"k"],[11,7,"k"],[11,8,"k"],[10,15,"k"],[11,15,"k"],[11,16,"k"],[13,10,"n"],[12,11,"n"],[12,12,"n"],[13,13,"n"]];
function shred(top,face,{dx=0,strip=null,tear=null}={}){
  const g=shift(folder({face,paper:top}),0,dx);
  if(strip){ const [r0,len]=strip;
    for(const c of [8,10,13,15]) for(let r=r0;r<r0+len;r++) put(g,r,c+dx,(r+c)%2?"W":"S"); }
  if(tear) set(g,[[tear,7+dx,"c"]]);
  return g;
}
const SHRED=[
  [shred(1,"idle"),500],[shred(1,"shock"),250],
  [shred(3,"shock"),110],[shred(5,"shock",{dx:-1}),110],[shred(7,"shock",{dx:1}),110],[shred(9,"error",{dx:-1}),110],
  [shred(9,"error",{dx:1,strip:[19,1]}),100],[shred(9,"error",{dx:-1,strip:[19,2]}),100],[shred(9,"error",{dx:1,strip:[19,3]}),100],
  [shred(9,"error",{dx:-1,strip:[19,3]}),100],[shred(9,"error",{strip:[20,2]}),120],[shred(9,"error",{strip:[21,1]}),120],
  [shred(9,"sad",{tear:12}),350],[shred(9,"sad",{tear:13}),350],[shred(9,"sad",{tear:14}),350],[shred(9,"sad"),900],
];

// stopped (esc): startled "!" on the page, the folder snaps back up over it, a bounce, then a sheepish side-eye and a sweat drop
FACES.sheepish=[[10,7,"w"],[10,8,"k"],[11,7,"k"],[11,8,"k"],[10,15,"w"],[10,16,"k"],[11,15,"k"],[11,16,"k"],
                [13,10,"n"],[13,11,"n"],[13,12,"n"],[13,13,"n"]];
const BANG=[[1,2,"R"],[1,3,"R"],[2,2,"R"],[2,3,"R"],[3,2,"R"],[3,3,"R"],[5,2,"R"],[5,3,"R"]];
const sweat=(g,r)=>{ set(g,[[r,19,"C"],[r+1,19,"c"],[r+2,18,"c"],[r+2,19,"c"]]); return g; };
const withPts=(g,pts)=>{ set(g,pts); return g; };
const stoppedFrames=()=>[
  [withPts(sheet({face:"closed"}),BANG),160],
  ...[...EASE].reverse().map(dy=>[pulled(dy,"shock"),30]), [pulled(0,"shock"),50],
  ...[1,2,3,4,5].map(p=>[folder({face:"shock",paper:p}),35]),
  [shift(folder({face:"shock"}),-1,0),90],[folder({face:"shock"}),90],
  [sweat(folder({face:"sheepish"}),8),260],[sweat(folder({face:"sheepish"}),9),260],[sweat(folder({face:"sheepish"}),10),260],
  [folder({face:"sheepish"}),500],[folder({face:"blink"}),120],[folder(),400],
];

const makeF=()=>({
  idle:{desc:"Waiting at the prompt. Blinks now and then.",
    frames:[[folder(),2200],[folder({face:"blink"}),130],[folder(),900],[folder({face:"blink"}),130]]},
  thinking:{desc:"Paper rises row by row, then the folder slides down and away, leaving the page. It reads down the page while the scrollbar moves.",
    intro:[...[5,4,3,2,1].map(p=>[folder({face:"up",paper:p}),70]), [pulled(0),160],
           ...EASE.map(dy=>[pulled(dy),55]), [sheet({face:"closed"}),180]],
    frames:Array.from({length:12},(_,i)=>[sheet({scroll:i*GAP/2}),150])},
  done:{desc:"The folder slides back up under the page, the page sinks in row by row, then a happy little hop.",
    intro:[[sheet({face:"closed"}),220], ...[...EASE].reverse().map(dy=>[pulled(dy,"blink"),55]), [pulled(0,"blink"),140],
           ...[1,2,3,4,5].map(p=>[folder({face:"blink",paper:p}),70])],
    frames:[[folder({face:"happy"}),380],[shift(folder({face:"happy"}),-1,0),380]]},
  "error · v1 paper jam":{desc:"Pages wedge out crooked, one flies off, X eyes, sweat drop, red alert. The folder shakes.",
    frames:[[jam(-1,3),90],[jam(1,4),90],[jam(-1,5),90],[jam(1,6),90],[jam(0,7),600]]},
  "error · v2 shredder":{desc:"The page gets sucked in, the folder rattles like a shredder, strips fall out the bottom, then a sad face and a tear.",
    frames:SHRED},
  stopped:{desc:"Esc: a startled ! on the page, the folder snaps back up over it, a bounce, then a sheepish side-eye and a sweat drop.",
    frames:stoppedFrames()},
});
const F=makeF();
GAP=4; const F_CELLS=makeF(); GAP=2;


// one terminal row = two pixel rows: bottom pixel is the ▄ foreground, top pixel the background.
// ▄ not ▀: fonts like SF Mono in Terminal.app draw ▀ starting below the cell top, so the bottom pixel's color
// leaked into a band above the top pixel. ▄ reaches the cell bottom, and same-color pairs are a plain colored space.
const ESC="\x1b[";
const hex=h=>{const n=parseInt(h.slice(1),16);return `${n>>16};${n>>8&255};${n&255}`;};
export function toLines(grid,pal=FPAL){
  const out=[];
  for(let r=0;r<grid.length;r+=2){
    let s="";
    for(let c=0;c<grid[0].length;c++){
      const t=pal[grid[r][c]], b=pal[grid[r+1]?.[c]];
      if(t&&t===b) s+=`${ESC}48;2;${hex(t)}m `;
      else if(t&&b) s+=`${ESC}38;2;${hex(b)}m${ESC}48;2;${hex(t)}m▄`;
      else if(t) s+=`${ESC}49m${ESC}38;2;${hex(t)}m▀`;
      else if(b) s+=`${ESC}49m${ESC}38;2;${hex(b)}m▄`;
      else s+=`${ESC}49m `;
    }
    out.push(s+`${ESC}0m`);
  }
  return out;
}
const pre=list=>(list||[]).map(([g,ms])=>[toLines(g),ms]);
export const MASCOT={
  idle:{frames:pre(F.idle.frames)},
  thinking:{intro:pre(F.thinking.intro),frames:pre(F.thinking.frames)},
  done:{intro:pre(F.done.intro),frames:pre(F.done.frames)},
  error:{frames:pre(F["error · v2 shredder"].frames)},
  stopped:{frames:pre(F.stopped.frames)},
};

// Fallback for terminals that draw ▀ ▄ from the font with gaps (e.g. extra line spacing):
// one plain colored space per cell, so 2 pixel rows collapse into 1. Details win over fills.
const RANK="knRcCMOITbwYtSBDLFW";
const pick=(a,b)=>!FPAL[a]?b:!FPAL[b]?a:(RANK.indexOf(a)<=RANK.indexOf(b)?a:b);
export function toCellGrid(grid){
  const out=[];
  for(let r=0;r<grid.length;r+=2) out.push(grid[r].map((ch,c)=>pick(ch,grid[r+1]?.[c]??".")));
  return out;
}
export function toCells(grid,pal=FPAL){
  return toCellGrid(grid).map(row=>row.map(ch=>pal[ch]?`${ESC}48;2;${hex(pal[ch])}m `:`${ESC}49m `).join("")+`${ESC}0m`);
}
export const MASCOT_CELLS=Object.fromEntries(Object.entries(MASCOT).map(([k])=>{
  const G=F_CELLS, src={idle:G.idle.frames,thinking:G.thinking.frames,done:G.done.frames,error:G["error · v2 shredder"].frames,stopped:G.stopped.frames}[k];
  const intro={thinking:G.thinking.intro,done:G.done.intro}[k];
  const cv=list=>(list||[]).map(([g,ms])=>[toCells(g),ms]);
  return [k,{intro:cv(intro),frames:cv(src)}];
}));
export { F, F_CELLS, FPAL };
