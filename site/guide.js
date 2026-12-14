import { icon } from './shared'
const field=document.querySelector('.search input')
const links=[...document.querySelectorAll('aside a')]
const sections=links.map(link=>document.getElementById(link.hash.slice(1)))
const label=document.getElementById('matches')
field.oninput=()=>{
  const q=field.value.trim().toLowerCase()
  let hits=0
  links.forEach((link,i)=>{
    const ok=sections[i].textContent.toLowerCase().includes(q)
    link.hidden=!ok
    if(ok) hits++
  })
  label.textContent=q?(hits?'找到 '+hits+' 个章节':'没有匹配的章节，试试「模型」或「端口」'):''
}
document.addEventListener('keydown',e=>{
  if(e.key==='/'&&document.activeElement!==field){e.preventDefault();field.focus()}
  if(e.key==='Escape'){field.value='';field.oninput();field.blur()}
})
function track(){
  const i=sections.findLastIndex(s=>s.getBoundingClientRect().top<=145)
  links.forEach((a,j)=>a.classList.toggle('active',j===Math.max(0,i)))
}
window.addEventListener('scroll',track,{passive:true})
track()
for(const pre of document.querySelectorAll('pre')){
  const button=document.createElement('button')
  button.className='copy'
  button.innerHTML=icon('copy')
  button.setAttribute('aria-label','复制代码')
  button.onclick=async()=>{
    try{
      await navigator.clipboard.writeText(pre.querySelector('code').textContent.trimEnd())
      button.innerHTML=icon('check')
    }catch{
      const range=document.createRange()
      range.selectNodeContents(pre.querySelector('code'))
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      button.textContent='请手动复制'
    }
    setTimeout(()=>button.innerHTML=icon('copy'),1700)
  }
  pre.append(button)
}
