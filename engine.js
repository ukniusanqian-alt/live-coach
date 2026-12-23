// 单向流式识别。所有时刻和持续时间均为秒，不读取系统时钟或页面。
import {geometry, dist, measure} from './moves.js'

const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x))
const sec=x=>Math.round(x*1000)/1000
function median(xs) {
  const a=xs.slice().sort((x,y)=>x-y), m=a.length>>1
  return a.length%2 ? a[m] : (a[m-1]+a[m])/2
}

function cueFor(m,r) {
  // 朝下发力的动作和从上方起始的卧推，位置与用力方向不同。
  const out=m.downFirst?r.down:r.up, back=m.downFirst?r.up:r.down
  const effort=m.signal==='bench'?back:out, release=m.signal==='bench'?out:back
  if (m.pause===0 && r.top>.88) return '到顶就接着做，别停太久'
  if (m.pause && r.top<m.pause*.78) return '伸到位后再稳住' + ({1:'一',2:'两',5:'五'}[m.pause]??m.pause) + '秒'
  if (m.release && release<m.release*.66) return '放回再慢一点，数两秒'
  if (m.effort && effort<m.effort*.55) return '推起慢一点，用一秒'
  if ((m.releaseSlow && back<.48) || (m.slowOut && out<.48)) return '再慢一点，稳住节奏'
  if (!r.full) return '这下幅度小了，累了就先歇'
  return ''
}

// 两个观测值按经过的时间加权。
function blend(a,b,weight) {
  return a+(b-a)*weight
}

// 都用最近最多五下的中位数。第一下归位后立即开始校准，分组、换人、换侧时不借用旧组。
const recent=reps=>reps.slice(-5)
const continuity=.8
function idleTime(tr) {
  const limit=tr.m.idle
  const reps=recent(tr.reps), last=reps.at(-1)
  // 未开组时只知道单次往返耗时。开组后用两个完整节拍判停，避免把隔很久的试拉算进前组。
  if (!tr.active) return clamp(2*(last.end-last.start),limit/2,limit)
  if (reps.length<3) return limit
  const periods=reps.slice(1).map((r,i)=>r.end-reps[i].end)
  return clamp(2*median(periods),limit/2,limit)
}

// 一次往返后至少有一个躯干支点回到原处。胸靠垫的划船还要保持肩部稳定。
function samePosition(m,begin,g) {
  const shoulders=dist(g.s,begin.s), hips=dist(g.h,begin.h)
  const shift=m.signal==='row'?shoulders:Math.min(shoulders,hips)
  return shift<=.38*begin.l && Math.abs(g.l/begin.l-1)<=.46
}

// 各条手臂的波形独立处理。共同运动的关节用一条对称信号。
class Cycle {
  constructor(move,side) {
    this.m=move
    this.side=side
    this.reset()
  }
  reset() {
    this.tail=[]
    this.wave=null
    this.last=-Infinity
    this.hold=0
  }
  sample(t,raw,g,history) {
    if (t-this.last>continuity) this.reset()
    if (!Number.isFinite(raw)) return
    const m=this.m
    const tail=this.tail
    const v=blend(raw,tail.at(-1)?.v??raw,Math.exp(-(t-this.last)/m.tau))
    this.last=t
    const point={t,raw,v,h:g.h,s:g.s,l:g.l}
    if (m.signal==='row') {
      point.wrist=(g.s.y-g.w.y)/g.l
      point.reach=Math.abs(g.s.x-g.w.x)/g.l
    }
    if (m.signal==='overhead') point.face=g.p[0].y-g.w.y
    if (m.signal==='curl') {
      const {p}=g
      const elbow=p[13+this.side], hand=p[15+this.side]
      point.elbowHeight=p[11+this.side].y-elbow.y
      point.wristUp=elbow.y-hand.y
      const other=p[16-this.side]
      point.otherUp=other.v>m.visibility ? p[14-this.side].y-other.y : 0
      point.visible=hand.v>m.visibility
      point.leftHeight=p[11].y-p[15].y
      point.rightHeight=p[12].y-p[16].y
    }
    tail.push(point)
    while(tail[0].t<t-m.approach) tail.shift()

    if (!this.wave) {
      const low=Math.min(...tail.map(p=>p.v))
      if (v-low<m.minSpan) return
      const prior=recent(history)
      const norm=prior.length ? median(prior.map(r=>r.amplitude)) : 0
      const base=prior.length ? median(prior.map(r=>r.peak-r.amplitude)) : low
      // 冷启动须有两倍噪声底的行程。之后用本次起点和本组典型起点中较高者，防止下冲后反弹。
      const gate=norm ? Math.max(low,base)+.55*norm : low+m.minSpan*2
      if (v<gate || (norm && low>base+.45*norm)) return
      // 首次推肩、下拉时肘要到肩线另一侧。腿屈伸开组时踝要接近髋高，
      // 剩下的投影距离不超过已走行程的一半。防止弯腰调器械的小幅往返建立错误基准。
      if (!norm && (m.signal==='overhead'||m.signal==='pull') && v<0) return
      if (prior.length<m.confirm && m.signal==='leg' && -v>m.tolerance*(v-low)) return
      const start=tail.findLastIndex(p=>p.v<=low+(v-low)*.16)
      const path=tail.slice(start)
      this.wave={path,low,peak:v,norm,base}
      return
    }
    const w=this.wave, path=w.path
    if (t-path[0].t>m.max) {
      this.reset()
      return
    }
    w.peak=Math.max(w.peak,v)
    const prevPoint=path.at(-1)
    path.push(point)
    const span=w.peak-w.low
    const band=w.peak-span*m.topBand
    const first=path.find(p=>p.v>=band)
    this.hold=v>=band?sec(t-first.t):0
    // 回到通常起点以上约三分之一行程时算归位，同时要求本次已回走至少 55%。
    const release=w.norm
      ? clamp(Math.max(w.base,w.low)+w.norm*.33,w.low+span*.25,w.low+span*.45)
      : w.low+.45*span
    if (v>release) {
      w.returned=null
      return
    }
    if (!w.returned) {
      // 只在已收到的两点之间估计越线时刻，长缺口不能充当归位确认。
      const fraction=prevPoint.v>v ? clamp((release-v)/(prevPoint.v-v),0,1) : 0
      const since=t-prevPoint.t<.25 ? t-(t-prevPoint.t)*fraction : t
      w.returned={t,since}
    } else if (t-prevPoint.t>=.25) {
      // 确认重新计时，仍保留首次越线的时间用于延迟统计。
      w.returned.since=t
    }
    if (t-w.returned.since<.065) return
    this.wave=null
    this.hold=0
    this.tail=path.filter(p=>p.t>=w.returned.t)
    const last=path.findLast(p=>p.v>=band)
    // 用原始信号最后一次进入归位带的首帧定位完成点；抗抖确认发生在稍后的当前帧。
    const near=path.filter(p=>p.t>last.t && p.t>=w.returned.t-.5 && p.t<=w.returned.t)
    const crossed=near.findLastIndex(p=>p.raw>release)
    const end=(near[crossed+1]??w.returned).t
    const begin=path[0]
    if (end-begin.t<m.min || end-begin.t>m.max) return
    if (!samePosition(m,begin,g)) return
    if (m.signal==='curl') {
      // 单臂弯举的峰值要有同侧腕部可见的证据，肘在肩下、手在肘上，两腕不能同时举过肩。
      const top=path.filter(p=>p.v>=band)
      const level=field=>median(top.map(p=>p[field]))
      if (!top.some(p=>p.visible) || level('elbowHeight')>=0 || level('wristUp')<=0) return
      // 刚换手还没有本侧基准时，还需这条前臂比对侧抬得高，减少同一动作重复开组。
      if (!w.norm && level('wristUp')<=level('otherUp')) return
      if (level('leftHeight')>=0 && level('rightHeight')>=0) return
    }
    // 开组前再核对整个峰区，单个髋部跳点不足以确认踝已经伸到位。
    if (m.signal==='leg' && history.length<m.confirm) {
      const peakLevel=median(path.filter(p=>p.v>=band).map(p=>p.v))
      if (-peakLevel>m.tolerance*span) return
    }
    let wrist
    if (m.signal==='row') {
      // 手臂起初应向前伸而非垂在身侧。靠近胸部时把手轨迹应当可重复。
      // 纵向偏离超过本组通常拉程的一半，按偏离把手处理。组间换握法可重学。
      if (begin.reach<Math.abs(begin.wrist)) return
      wrist=median(path.filter(p=>p.v>=band).map(p=>p.wrist))
      if (w.norm && Math.abs(wrist-median(recent(history).map(r=>r.wrist)))>m.tolerance*w.norm) return
    }
    // 推肩要把手举过脸，排除向前伸手拿东西。
    if (m.signal==='overhead' && median(path.filter(p=>p.v>=band).map(p=>p.face))<0) return
    // 用同一条原始信号的两个端区测量时长，滑动中过峰的时间不算停顿。
    const rise=path.findIndex(p=>p.t>=first.t-.4 && p.raw>=band)
    const apex=path.findLast(p=>p.t<=Math.min(end,last.t+.18) && p.raw>=band)
    const arrived=rise>=0?Math.min(first.t,path[rise].t):first.t
    const departed=Math.max(arrived,Math.min(end,apex?.t??last.t))
    const out=arrived-begin.t, back=end-departed
    const stay=departed-arrived
    if (out<.015 || back<.015) return
    const prev=history.at(-1)
    const wait=prev?Math.max(0,begin.t-prev.end):0
    const r={start:sec(begin.t),end:sec(end),up:sec(m.downFirst?back:out),down:sec(m.downFirst?out:back),
      top:sec(m.downFirst?wait:stay),bottom:sec(m.downFirst?stay:wait),
      amplitude:sec(span),peak:sec(w.peak),full:span>=.8*w.norm,normal:sec(w.norm||span),
      side:m.sides?(this.side?'右':'左'):null,detected:sec(t)}
    if (m.signal==='row') r.wrist=sec(wrist)
    return r
  }
}

function framing(g) {
  if (!g) return '没看到你，请站到画面中央'
  const {p,l,aspect}=g
  const edge=i=>p[i].y<.01 || p[i].y>.99 || p[i].x<.01*aspect || p[i].x>.99*aspect
  if (l>.36) return '太近了，把手机往后挪，留出手脚的位置'
  if ([0,15,16,27,28].some(edge) || Math.max(p[27].v,p[28].v)<.2 || Math.max(p[15].v,p[16].v)<.2)
    return '身体没拍全，请挪远手机，露出手脚和头顶'
  if (l<.092) return '太远了，把手机往你这边挪一点'
  return ''
}

class Track {
  constructor(m,reverse) {
    this.m=m
    this.reverse=reverse
    this.clear()
  }
  clear() {
    this.cycles=Array.from({length:this.m.sides?2:1},(_,i)=>new Cycle(this.m,i))
    this.reps=[]
    this.active=false
    this.cued=false
    this.held=null
    this.hold=0
  }
  // 同一人的位置和尺度通常连续。检测器交换输出顺序时，下标也随之更新。
  distance(g) {
    const score=prev=>{
      const shift=(dist(prev.h,g.h)+dist(prev.s,g.s))/(prev.l+g.l)
      return shift+Math.abs(Math.log(g.l/prev.l))*.65
    }
    return Math.min(score(this.g),score(this.ref))
  }
  locate(g,index,t) {
    // 短时参考只帮助认人，瞬时坐标跳动后允许接回。计次仍使用当前观测。
    if (this.ref && t-this.seen<continuity) {
      const weight=Math.exp(-(t-this.seen)/.3)
      const mix=(a,b)=>blend(a,b,weight)
      const pos=k=>({x:mix(g[k].x,this.ref[k].x),y:mix(g[k].y,this.ref[k].y)})
      this.ref={s:pos('s'),h:pos('h'),l:mix(g.l,this.ref.l)}
    } else this.ref=g
    this.g=g
    this.seen=t
    this.index=index
  }
  feed(g,index,t) {
    this.locate(g,index,t)
    const m=this.m
    if (m.kind==='hold') {
      if (measure(m,g)) {
        if (!this.held) this.held={start:t,last:t,seconds:0}
        const duration=t-this.held.last
        if (duration<=.38) this.held.seconds+=duration
        this.held.last=t
        this.hold=sec(this.held.seconds)
      }
      return
    }
    const found=[]
    for (const c of this.cycles) {
      const raw=measure(m,g,this.reverse,c.side)
      const history=m.sides?this.reps.filter(r=>r.side===(c.side?'右':'左')):this.reps
      const r=c.sample(t,raw,g,history)
      if (r) found.push(r)
    }
    this.hold=Math.max(...this.cycles.map(c=>c.hold))
    // 一次只练一臂时，遮挡可让另一侧跟着动。去掉同拍的副本。
    if (found.length>1 && this.active) return found.find(r=>r.side===this.reps.at(-1).side)
    return found.sort((a,b)=>b.amplitude-a.amplitude)[0]
  }
}

export class Coach {
  constructor(move,{aspect=9/16,reverse=false}={}) {
    if (!move || !Number.isFinite(aspect) || aspect<=0) throw new TypeError('请指定动作和有效的画面宽高比')
    this.move=move
    this.aspect=aspect
    this.reverse=reverse
    this.tracks=[]
    this.focus=null
    this.index=-1
    this.hint=''
    this.hold=0
    this.time=-Infinity
  }
  resize(aspect) {
    if (!Number.isFinite(aspect) || aspect<=0 || aspect===this.aspect) return
    const ratio=aspect/this.aspect
    this.aspect=aspect
    // 旋转后两帧坐标系不同。保留已确认的次数，清掉跨方向的半程动作。
    if (Math.abs(ratio-1)<.02) return
    for (const tr of this.tracks) {
      tr.g.s.x*=ratio
      tr.g.h.x*=ratio
      tr.g.l=dist(tr.g.s,tr.g.h)
      tr.ref=tr.g
      if (!tr.active) tr.clear()
      else for (const c of tr.cycles) c.reset()
    }
  }
  _end(track,t,events) {
    if (track.active) {
      const {reps,held}=track
      const start=held?.start??reps[0].start, end=held?.last??reps.at(-1).end
      events.push({type:'end',at:sec(t),start:sec(start),end:sec(end),reps,seconds:sec(held?.seconds??end-start)})
    }
    track.clear()
    if (this.focus===track) this.focus=null
  }
  _publish(track,rep,t,events) {
    if (this.focus?.active && this.focus!==track) return
    const m=this.move
    if (m.kind==='hold') {
      if (track.active || track.hold<1.5) return
    } else {
      if (!rep) return
      const prev=track.reps.at(-1)
      if (prev && rep.end-prev.end<m.interval) return
      if (prev && m.sides && !track.active && rep.start-prev.end>4) {
        track.reps=[]
        rep.bottom=0
      } else if (prev && m.sides && prev.side!==rep.side) {
        const other=track.cycles[prev.side==='右'?1:0]
        if (other.wave || rep.start-prev.end<.9) return
        this._end(track,t,events)
        rep.bottom=0
      }
      track.reps.push(rep)
      if (track.reps.length<m.confirm) {
        // 候选在归位时立即发出。确认开组前不读数、也不写训练记录。
        events.push({type:'candidate',at:sec(t),rep})
        return
      }
    }
    const opening=!track.active
    if (opening) {
      track.active=true
      this.focus=track
      for (const other of this.tracks) if (other!==track) other.clear()
      events.push({type:'start',at:sec(t),start:sec(track.held?.start??track.reps[0].start)})
    }
    const batch=opening ? track.reps : [rep]
    for (const item of batch) {
      const cue=track.cued?'':cueFor(m,item)
      if (cue) track.cued=true
      events.push({type:'rep',at:sec(t),rep:item,cue,backfill:item.detected<sec(t)})
    }
  }
  tick(t) {
    if (!Number.isFinite(t) || t<this.time) throw new RangeError('需要按时间顺序输入秒数')
    this.time=t
    const events=[]
    for (const tr of this.tracks) {
      if (tr.held && t-tr.held.last>.65) this._end(tr,t,events)
      const last=tr.reps.at(-1)
      const moving=tr.cycles.some(c=>c.wave && t-c.last<continuity && t-c.wave.path[0].t<this.move.max)
      if (last && !moving && t-last.end>idleTime(tr)) this._end(tr,t,events)
      if (!tr.active && t-tr.seen>1.25) this._end(tr,t,events)
    }
    this.tracks=this.tracks.filter(tr=>tr.active || t-tr.seen<=1.25)
    if (!this.focus || t-this.focus.seen>.57) {
      this.index=-1
      this.hold=0
    }
    return events
  }
  push(t,people=[]) {
    const events=this.tick(t)
    const current=people.slice(0,2).map((p,i)=>({g:geometry(p,this.aspect),i})).filter(o=>o.g)
    // 识别器偶尔把同一副肩髋同时给两个人位，不能由副本接管计数。
    if (current.length===2) {
      const [a,b]=current.map(person=>person.g)
      if (dist(a.s,b.s)+dist(a.h,b.h)<.19*(a.l+b.l)) current.pop()
    }
    const edges=[]
    for (const person of current) for (const tr of this.tracks) {
      // 只按姿态决定能否接回。漏检过的时长只作匹配排序，避免降帧时重复惩罚。
      const cost=tr.distance(person.g)
      const affinity=tr.active ? .26 : tr.reps.length ? .12 : 0
      const gap=t-tr.seen
      if (cost<.78+Math.min(.35,gap)) edges.push({person,tr,cost:cost-affinity+Math.min(.25,gap*.18)})
    }
    const taken=new Set()
    for (const {person,tr} of edges.sort((a,b)=>a.cost-b.cost)) {
      if (person.tr || taken.has(tr)) continue
      person.tr=tr
      taken.add(tr)
    }
    // 独立积累两个人的信号，先出现完整连续动作的人锁定到组末。
    current.sort((a,b)=>b.g.l-a.g.l)
    for (const p of current) {
      if (!p.tr) {
        p.tr=new Track(this.move,this.reverse)
        this.tracks.push(p.tr)
      }
      if (this.focus?.active && p.tr!==this.focus) {
        p.tr.locate(p.g,p.i,t)
        continue
      }
      const rep=p.tr.feed(p.g,p.i,t)
      this._publish(p.tr,rep,t,events)
    }
    if (!this.focus?.active) {
      const candidate=current.find(p=>p.tr.reps.length || p.tr.held)
      this.focus=candidate?.tr??(current.find(p=>p.tr===this.focus)?.tr||current[0]?.tr)
    }
    const selected=current.find(p=>p.tr===this.focus)
    this.index=selected?.i??-1
    this.hint=framing(selected?.g)
    this.hold=selected?.tr.hold??0
    return events
  }
  finish(t=this.time) {
    const events=this.tick(t)
    for (const tr of this.tracks) this._end(tr,t,events)
    this.tracks=[]
    this.hold=0
    this.index=-1
    return events
  }
}
