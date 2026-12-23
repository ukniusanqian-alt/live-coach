// 坐标先换成画面高度单位。每条信号从小到大表示「起点 → 动作远端」。
// 保留动作本身的几何关系，删除各动作手填的起点、终点坐标。
const front = '手机正对你，离约三米，镜头齐胸，举起双手也要拍全。'
const side = '手机放在正侧面，离约三米，镜头齐腰，手脚都留在画面里。'
const floor = '手机放在垫子长边外约两米半，垫高到膝盖，横着拍全身，避开逆光。'
const seated = '手机在正侧面约两米半，镜头齐坐着的胸口，把手伸到最远也要拍全。'
const bridge = {pause:2, releaseSlow:true, posture:'floor', minSpan:.075}
const bench = {downFirst:true, effort:1, release:2, pause:0, posture:'incline'}
const benchCamera = '手机放在凳子正侧面约两米半，镜头齐凳面上方半米，拍全头、胯和哑铃。'
const common = Object.freeze({kind:'reps', posture:'upright', sides:false, downFirst:false,
  min:.55, max:15, interval:1.2, idle:12, tau:.14, confirm:2, topBand:.2, approach:2,
  minSpan:.15, tolerance:.5, visibility:.15})
const definitions = []
function add(name, signal, camera, tempo, options) {
  definitions.push(Object.freeze({...common, rest:75, tested:false, name, signal, camera, tempo, ...options}))
}

// 只按白名单取定性字段，不复制名称、计划处方、考过标记或动作例外。
export function blindMove({signal,posture,downFirst,sides,kind}) {
  return Object.freeze({...common,signal,posture,downFirst,sides,kind})
}

add('平凳哑铃卧推','bench',benchCamera,'放两秒，推一秒，到顶不停',{...bench,posture:'floor'})
add('上斜哑铃卧推','bench',benchCamera,'放两秒，推一秒，到顶不停',bench)
add('坐姿推胸机','press',seated,'推一秒，放两秒',{effort:1,release:2})
add('绳索下压','pressDown',side,'往下压直，慢慢放回胸口',{downFirst:true,releaseSlow:true})
add('坐箱深蹲','squat',side,'慢慢坐下，轻碰箱子就起身',{downFirst:true,slowOut:true})
add('哑铃臀桥(胯上压一只哑铃)','bridge',floor,'顶上停两秒，慢慢放下',bridge)
add('登台阶','step',side,'一条腿做完再换，下来要慢',{releaseSlow:true})
add('夹腿机','knees','手机正对膝盖，离约两米半，镜头齐坐着的腰部。','慢开慢合',
  {slowOut:true,releaseSlow:true})
add('站姿提踵','heel','手机在侧面约两米，垫高到小腿，脚尖和脚跟都要看得见。','踮到最高停一秒再放下',
  {pause:1,slowOut:true,minSpan:.05})
add('鸟狗式','bird',floor,'每下伸平停五秒，左右交替',{tested:true,pause:5,posture:'floor',min:2})
add('侧桥','plank',floor,'撑二十秒，换边',{kind:'hold',posture:'floor',pause:20})
add('高位下拉机','pull',front,'拉到锁骨稍停，两秒放回',{tested:true,downFirst:true,release:2})
add('坐姿划船机(胸口有靠垫)','row',seated,'向后拉，两秒送回',{tested:true,release:2})
add('坐姿推肩机','overhead',front,'到顶不停，两秒放回',{tested:true,release:2,pause:0})
add('坐姿哑铃侧平举','raise',front,'抬到肩高，两秒放下',{release:2})

// 考过只表示有回放题，不表示识别没有误差。
add('臀桥','bridge',floor,'顶上停两秒，慢慢放下',{...bridge,tested:true})
add('趴斜凳哑铃划船','inclineRow',benchCamera,'稳稳拉回，控制下放',
  {tested:true,posture:'incline',releaseSlow:true})
add('坐凳哑铃弯举','curl',front,'一边做完再换，慢慢放回',
  {tested:true,sides:true,releaseSlow:true})
// 交替提膝计的是单侧飞快收回的半个左右周期，抬膝端没有停顿。
add('平板交替提膝','mountain',floor,'两边交替，收膝后伸直',{tested:true,posture:'floor',min:.4})
add('坐姿腿屈伸','leg','手机放在斜前方约三米，镜头齐膝，拍全髋和两只脚。','伸直再放回，不甩腿',
  {tested:true,posture:'incline'})
add('站姿髋部机往前抬腿','hip',side,'抬起再慢慢放下',{tested:true,releaseSlow:true})
add('单臂划船','singleRow',seated,'一侧做完再换，慢慢送回',{sides:true,releaseSlow:true,posture:'incline'})

export const moves = Object.freeze(definitions)
const names = new Map(moves.map(move=>[move.name,move]))
for (const [name,canonical] of Object.entries({
  '高位下拉':'高位下拉机','坐姿划船机':'坐姿划船机(胸口有靠垫)',
  '哑铃臀桥':'哑铃臀桥(胯上压一只哑铃)','鸟狗':'鸟狗式','坐姿哑铃弯举':'坐凳哑铃弯举'
})) names.set(name,names.get(canonical))
export const getMove = name => names.get(name?.trim().replaceAll('（','(').replaceAll('）',')')) ?? null

export const dist = (a,b)=>Math.hypot(a.x-b.x,a.y-b.y)
export function geometry(landmarks,aspect) {
  if (!landmarks || landmarks.length<33) return null
  const p = landmarks.map(q=>({x:q.x*aspect,y:q.y,v:q.visibility??1}))
  const mid=i=>({x:(p[i].x+p[i+1].x)/2,y:(p[i].y+p[i+1].y)/2})
  const s=mid(11), h=mid(23), l=dist(s,h)
  if (!(l>.045 && l<.93) || Math.max(p[11].v,p[12].v)<.2 || Math.max(p[23].v,p[24].v)<.15) return null
  return {p,s,h,l,k:mid(25),a:mid(27),e:mid(13),w:mid(15),aspect}
}
// 负数只用来统一方向。躺姿、双手或双脚共同运动时不跟踪左右标签。
export function measure(move,g,reverse=false,side=0) {
  const {p,s,h,l,e,w,k,a}=g
  const upright=(h.y-s.y)/l
  if ((move.posture==='upright' && upright<.48) ||
      (move.posture==='floor' && Math.abs(upright)>.63)) return null
  const wrist=(s.y-w.y)/l
  const eitherVisible=i=>Math.max(p[i].v,p[i+1].v)>move.visibility
  switch (move.signal) {
    case 'pull': return eitherVisible(13) ? (e.y-s.y)/l : null
    case 'overhead': {
      // 正面双臂推肩时两腕各在一侧。两腕同时越过同一侧肩，通常是遮挡后重合。
      const oneSide=Math.min(p[15].x,p[16].x)>Math.max(p[11].x,p[12].x) ||
        Math.max(p[15].x,p[16].x)<Math.min(p[11].x,p[12].x)
      if (!eitherVisible(13)) return null
      if (!oneSide) return (s.y-e.y)/l
      const side=Math.abs(w.x-p[11].x)<Math.abs(w.x-p[12].x)?0:1
      return (p[11+side].y-p[13+side].y)/l
    }
    case 'raise': return eitherVisible(13) ? (s.y-e.y)/l : null
    case 'row': return eitherVisible(15) ? -dist(s,w)/l : null
    case 'inclineRow': return eitherVisible(15) && upright<.85 ? -dist(s,w)/l : null
    case 'bench': return eitherVisible(15) && upright<.85 ? -wrist : null
    case 'press': return eitherVisible(15) ? dist(s,w)/l : null
    case 'pressDown': return eitherVisible(15) ? -wrist : null
    case 'squat': return eitherVisible(25) ? (h.y-k.y)/l : null
    case 'step': return eitherVisible(25) ? (Math.min(p[25].y,p[26].y)-h.y)/l : null
    case 'knees': return eitherVisible(25) ? (reverse?1:-1)*dist(p[25],p[26])/l : null
    case 'heel': return eitherVisible(29)&&eitherVisible(31) ? (p[31].y+p[32].y-p[29].y-p[30].y)/(2*l) : null
    case 'bridge': return Math.max(0,-upright)
    // 低机位透视下踝的横向位置漂移很大，髋踝距离以竖直投影为主。
    case 'leg': return eitherVisible(27) ? -(.75*(a.y-h.y)+.25*dist(a,h))/l : null
    case 'hip': return eitherVisible(25) ? Math.abs(p[25].y-p[26].y)/l : null
    case 'mountain': return eitherVisible(25) ? Math.abs(p[25].x-p[26].x)/l : null
    case 'bird': return Math.max(...[15,25,27].map(i=>eitherVisible(i)?Math.abs(p[i].y-p[i+1].y)/l:0))
    case 'singleRow': return p[15+side].v>move.visibility ? -dist(p[11+side],p[15+side])/l : null
    case 'curl': {
      const arm=p[11+side], hinge=p[13+side], hand=p[15+side]
      const len=dist(arm,hinge)+dist(hinge,hand)
      // 同侧腕被遮挡时只允许肘下的低位估计，且至少一只手可见。峰区另验同侧可见性。
      const lowered=hand.y>hinge.y && eitherVisible(15)
      return (hand.v>move.visibility || lowered) && len>move.minSpan*l ? 1-dist(arm,hand)/len : null
    }
    case 'plank': {
      // 肘在肩下支撑，髋接近肩膝连线。屈膝侧桥同样可计时。
      const line=Math.abs((k.x-s.x)*(s.y-h.y)-(s.x-h.x)*(k.y-s.y))/(l*dist(k,s))
      const support=[0,1].some(i=>p[13+i].v>move.visibility && (p[13+i].y-p[11+i].y)>.25*l &&
        Math.abs(p[13+i].x-p[11+i].x)<.47*l)
      return support && eitherVisible(25) && dist(s,k)>1.28*l && line<.17 && k.y>s.y+.12*l ? 1 : 0
    }
    default: return null
  }
}
