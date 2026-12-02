/* QuizHub frontend - talks to the Node.js backend through /api */
const app=document.getElementById('app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const roleName=r=>({teacher:'Teacher',student:'Student',admin:'Admin'}[r]||r);
const fmtDate=t=>t?new Date(t).toLocaleString():'—';

/* ---------- Session + API helper ---------- */
let token=sessionStorage.getItem('quizhub_token');
let me=JSON.parse(sessionStorage.getItem('quizhub_me')||'null');
function setSession(t,u){
  token=t;me=u;
  if(t){sessionStorage.setItem('quizhub_token',t);sessionStorage.setItem('quizhub_me',JSON.stringify(u))}
  else{sessionStorage.removeItem('quizhub_token');sessionStorage.removeItem('quizhub_me')}
}
async function api(path,opts={}){
  const headers={'Content-Type':'application/json'};
  if(token)headers.Authorization='Bearer '+token;
  let res;
  try{
    res=await fetch('/api'+path,{method:opts.method||'GET',headers,body:opts.body?JSON.stringify(opts.body):undefined});
  }catch(e){
    throw new Error('Cannot reach the server. Is it running?');
  }
  let data={};
  try{data=await res.json()}catch(e){}
  if(res.status===401&&token){
    setSession(null,null);view={name:'home'};
    toast(data.error||'Session expired. Please login again.');
    route();
    throw new Error(data.error||'Session expired.');
  }
  if(!res.ok){const err=new Error(data.error||'Something went wrong.');err.status=res.status;throw err}
  return data;
}
function toast(msg){
  const t=document.createElement('div');t.className='toast';t.textContent=msg;
  document.body.appendChild(t);setTimeout(()=>t.remove(),2600);
}
async function logout(){
  try{await api('/logout',{method:'POST'})}catch(e){}
  setSession(null,null);view={name:'home'};route();
}

/* ---------- Header ---------- */
function renderHeader(){
  const w=document.getElementById('who');
  w.innerHTML=me?`<span>${esc(me.name)} · <b>${roleName(me.role)}</b></span><button class="light sm" onclick="logout()">Logout</button>`:'';
}

/* ---------- Router ---------- */
let view={name:'home'};
function go(name,params={}){view={name,...params};route()}
async function route(){
  renderHeader();
  if(!me)return authView();
  if(view.name!=='builder'||me.role!=='teacher'){
    app.innerHTML='<div class="card empty">Loading…</div>';
  }
  try{
    if(me.role==='admin')return await adminView();
    if(me.role==='teacher'){
      if(view.name==='builder')return builderView();
      if(view.name==='submissions')return await submissionsView(view.id);
      return await teacherHome();
    }
    if(view.name==='attempt')return await attemptView(view.id);
    if(view.name==='result')return await resultView(view.id);
    return await studentHome();
  }catch(e){
    if(!me)return;
    app.innerHTML=`<div class="card empty">${esc(e.message)}<br><br><button class="sm" onclick="go('home')">Back to home</button></div>`;
  }
}

/* ---------- Auth ---------- */
let authMode='login',authRole='student';
function authView(){
  if(authMode==='signup'&&authRole==='admin')authRole='student';
  app.innerHTML=`
  <div class="card auth">
    <h2>${authMode==='login'?'Welcome back':'Create account'}</h2>
    <label>I am a</label>
    <div class="seg">
      <button class="${authRole==='student'?'on':''}" onclick="authRole='student';authView()">🎓 Student</button>
      <button class="${authRole==='teacher'?'on':''}" onclick="authRole='teacher';authView()">👩‍🏫 Teacher</button>
    </div>
    ${authMode==='signup'?`<label>Full name</label><input type="text" id="a_name" placeholder="e.g. Ali Khan">`:''}
    <label>Username</label><input type="text" id="a_user" autocomplete="username" placeholder="${authMode==='signup'?'letters, numbers, _ or .':''}">
    <label>Password</label><input type="password" id="a_pass" autocomplete="current-password" placeholder="${authMode==='signup'?'at least 6 characters':''}" onkeydown="if(event.key==='Enter')doAuth()">
    ${authMode==='login'?(authRole==='admin'
      ?`<p class="muted" style="margin:10px 0 0">🔐 Admin login · <a href="#" onclick="authRole='student';authView();return false">Back to Student/Teacher</a></p>`
      :`<p class="muted" style="margin:10px 0 0"><a href="#" onclick="authRole='admin';authView();return false">Admin login</a></p>`):''}
    <div class="err" id="a_err"></div>
    <div class="row" style="margin-top:16px">
      <button id="a_btn" onclick="doAuth()">${authMode==='login'?'Login':'Sign Up'}</button>
      <button class="ghost" onclick="authMode='${authMode==='login'?'signup':'login'}';authView()">
        ${authMode==='login'?'New here? Sign up':'Have an account? Login'}
      </button>
    </div>
  </div>`;
}
async function doAuth(){
  const username=document.getElementById('a_user').value.trim().toLowerCase();
  const password=document.getElementById('a_pass').value;
  const err=document.getElementById('a_err');
  const btn=document.getElementById('a_btn');
  err.textContent='';
  if(!username||!password){err.textContent='Please enter username and password.';return}
  btn.disabled=true;
  try{
    let data;
    if(authMode==='signup'){
      const name=document.getElementById('a_name').value.trim();
      if(!name){err.textContent='Please enter your name.';btn.disabled=false;return}
      data=await api('/signup',{method:'POST',body:{name,username,password,role:authRole}});
    }else{
      data=await api('/login',{method:'POST',body:{username,password,role:authRole}});
    }
    setSession(data.token,data.user);view={name:'home'};route();
  }catch(e){
    err.textContent=e.message;btn.disabled=false;
  }
}

/* ---------- Teacher: home ---------- */
let cache={quizzes:[]};
async function teacherHome(){
  const quizzes=await api('/teacher/quizzes');
  cache.quizzes=quizzes;
  app.innerHTML=`
  <div class="row between" style="margin-bottom:14px">
    <h2 style="margin:0">My Quizzes</h2>
    <button onclick="newQuiz()">+ Create Quiz</button>
  </div>
  ${quizzes.length?`<div class="grid">${quizzes.map(q=>{
    const m=q.questions.filter(x=>x.type==='mcq').length,t=q.questions.length-m;
    return `<div class="card" style="margin:0">
      <span class="badge b-mcq">${esc(q.subject)}</span>
      <h3 style="margin-top:10px">${esc(q.title)}</h3>
      <p class="muted">${m} MCQ · ${t} Theory · ${q.submissions} submission${q.submissions===1?'':'s'}</p>
      <div class="row">
        <button class="sm" onclick="go('submissions',{id:'${q.id}'})">Student Results</button>
        <button class="sm ghost" onclick="editQuiz('${q.id}')">Edit</button>
        <button class="sm danger" onclick="delQuiz('${q.id}')">Delete</button>
      </div></div>`}).join('')}</div>`
  :`<div class="card empty">No quizzes yet. Click <b>Create Quiz</b> to make your first one.</div>`}`;
}
async function delQuiz(id){
  if(!confirm('Delete this quiz and all its submissions?'))return;
  try{await api('/quizzes/'+id,{method:'DELETE'});toast('Quiz deleted');route()}
  catch(e){toast(e.message)}
}

/* ---------- Teacher: quiz builder ---------- */
let draft=null;
function newQuiz(){draft={id:null,subject:'',title:'',questions:[]};go('builder')}
function editQuiz(id){draft=JSON.parse(JSON.stringify(cache.quizzes.find(q=>q.id===id)));go('builder')}
function addQ(type){
  draft.questions.push(type==='mcq'
    ?{type:'mcq',text:'',options:['','','',''],correct:0}
    :{type:'theory',text:'',marks:5});
  builderView();
  window.scrollTo(0,document.body.scrollHeight);
}
function moveQ(i,d){
  const j=i+d;if(j<0||j>=draft.questions.length)return;
  [draft.questions[i],draft.questions[j]]=[draft.questions[j],draft.questions[i]];
  builderView();
}
function rmQ(i){draft.questions.splice(i,1);builderView()}
function builderView(){
  app.innerHTML=`
  <div class="row between" style="margin-bottom:14px">
    <h2 style="margin:0">${draft.id?'Edit Quiz':'Create Quiz'}</h2>
    <button class="ghost sm" onclick="go('home')">← Back</button>
  </div>
  <div class="card">
    <label>Subject</label>
    <input type="text" value="${esc(draft.subject)}" oninput="draft.subject=this.value" placeholder="e.g. Computer Science">
    <label>Quiz Title</label>
    <input type="text" value="${esc(draft.title)}" oninput="draft.title=this.value" placeholder="e.g. Chapter 3 - Data Structures">
  </div>
  <p class="muted">Add MCQs and theory questions in any order. Use ↑ ↓ to arrange them (e.g. theory in between MCQs).</p>
  ${draft.questions.map((q,i)=>`
  <div class="q">
    <div class="top">
      <div><b>Q${i+1}</b> <span class="badge ${q.type==='mcq'?'b-mcq':'b-theory'}">${q.type==='mcq'?'MCQ':'Theory'}</span></div>
      <div class="row" style="gap:6px">
        <button class="sm ghost" onclick="moveQ(${i},-1)">↑</button>
        <button class="sm ghost" onclick="moveQ(${i},1)">↓</button>
        <button class="sm danger" onclick="rmQ(${i})">✕</button>
      </div>
    </div>
    <textarea style="min-height:70px" placeholder="Type the question here..." oninput="draft.questions[${i}].text=this.value">${esc(q.text)}</textarea>
    ${q.type==='mcq'?`
      <label>Options (select the correct one)</label>
      ${q.options.map((o,k)=>`
        <div class="optedit">
          <input type="radio" name="c${i}" ${q.correct===k?'checked':''} onchange="draft.questions[${i}].correct=${k}">
          <input type="text" value="${esc(o)}" placeholder="Option ${'ABCD'[k]}" oninput="draft.questions[${i}].options[${k}]=this.value">
        </div>`).join('')}
    `:`
      <label>Marks</label>
      <input type="number" min="1" max="100" value="${q.marks}" style="max-width:120px" oninput="draft.questions[${i}].marks=+this.value||1">
      <p class="muted">Student will type the answer; you will check and give marks.</p>
    `}
  </div>`).join('')}
  <div class="row" style="margin-bottom:18px">
    <button class="ghost" onclick="addQ('mcq')">+ Add MCQ</button>
    <button class="ghost" onclick="addQ('theory')">+ Add Theory Question</button>
  </div>
  <div class="err" id="b_err"></div>
  <button id="b_save" onclick="saveQuiz()">💾 Save Quiz</button>`;
}
async function saveQuiz(){
  const err=document.getElementById('b_err');
  const btn=document.getElementById('b_save');
  err.textContent='';
  if(!draft.subject.trim()||!draft.title.trim()){err.textContent='Subject and title are required.';return}
  if(!draft.questions.length){err.textContent='Add at least one question.';return}
  for(const [i,q] of draft.questions.entries()){
    if(!q.text.trim()){err.textContent=`Question ${i+1} is empty.`;return}
    if(q.type==='mcq'&&q.options.some(o=>!o.trim())){err.textContent=`Fill all 4 options in question ${i+1}.`;return}
  }
  const body={subject:draft.subject.trim(),title:draft.title.trim(),questions:draft.questions};
  btn.disabled=true;
  try{
    if(draft.id)await api('/quizzes/'+draft.id,{method:'PUT',body});
    else await api('/quizzes',{method:'POST',body});
    toast('Quiz saved');go('home');
  }catch(e){
    err.textContent=e.message;btn.disabled=false;
  }
}

/* ---------- Teacher: submissions & grading ---------- */
function summaryTable(subs){
  const rows=subs.map(s=>{
    const c=s.score;
    const pct=c.max?Math.round(c.total/c.max*100):0;
    return `<tr>
      <td>${esc(s.studentName)}</td>
      <td>${c.mcq}/${c.mcqTotal}</td>
      <td>${c.thGot}/${c.thTotal}</td>
      <td><b>${c.total}/${c.max}</b></td>
      <td>${pct}%</td>
      <td><span class="badge ${s.graded?'b-ok':'b-wait'}">${s.graded?'Graded':'Needs grading'}</span></td>
    </tr>`}).join('');
  return `<div class="card"><h3>📊 Marks Summary (${subs.length} student${subs.length===1?'':'s'})</h3>
    <div class="tablewrap"><table>
      <thead><tr><th>Student</th><th>MCQ</th><th>Theory</th><th>Total</th><th>%</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>`;
}
async function submissionsView(id){
  const {quiz,submissions}=await api(`/quizzes/${id}/submissions`);
  const hasTheory=quiz.questions.some(q=>q.type==='theory');
  app.innerHTML=`
  <div class="row between" style="margin-bottom:14px">
    <h2 style="margin:0">${esc(quiz.title)} <span class="muted">· ${esc(quiz.subject)}</span></h2>
    <button class="ghost sm" onclick="go('home')">← Back</button>
  </div>
  ${submissions.length?summaryTable(submissions):''}
  ${submissions.length?submissions.map(s=>{
    const c=s.score;
    return `<div class="card">
      <div class="row between">
        <h3 style="margin:0">${esc(s.studentName)}</h3>
        <span class="badge ${s.graded?'b-ok':'b-wait'}">${s.graded?'Graded':'Needs grading'}</span>
      </div>
      <p class="muted">MCQ: ${c.mcq}/${c.mcqTotal} · Theory: ${c.thGot}/${c.thTotal} · <b>Total: ${c.total}/${c.max}</b> · Submitted ${fmtDate(s.submittedAt)}</p>
      ${quiz.questions.map((q,i)=>q.type==='theory'?`
        <div style="margin-top:12px">
          <b>Q${i+1}.</b> ${esc(q.text)} <span class="muted">(${q.marks} marks)</span>
          <div class="ans">${esc(s.answers[i]||'— no answer —')}</div>
          <div class="row" style="margin-top:6px">
            <span class="muted">Marks:</span>
            <input type="number" min="0" max="${q.marks}" step="0.5" style="width:90px" value="${s.theoryMarks[i]??''}" id="m_${s.id}_${i}">
          </div>
        </div>`:'').join('')}
      ${hasTheory?`<button class="sm" style="margin-top:14px" onclick="grade('${s.id}','${quiz.id}')">Save marks</button>`:''}
    </div>`}).join('')
  :`<div class="card empty">No student has attempted this quiz yet.</div>`}`;
}
async function grade(attId,quizId){
  const marks={};
  document.querySelectorAll(`[id^="m_${attId}_"]`).forEach(inp=>{
    const i=inp.id.split('_').pop();
    marks[i]=Number(inp.value||0);
  });
  try{
    await api(`/attempts/${attId}/grade`,{method:'POST',body:{marks}});
    toast('Marks saved');
    await submissionsView(quizId);
  }catch(e){toast(e.message)}
}

/* ---------- Student: home (only topics visible) ---------- */
async function studentHome(){
  const quizzes=await api('/student/quizzes');
  app.innerHTML=`
  <h2>Available Quizzes</h2>
  ${quizzes.length?`<div class="grid">${quizzes.map(q=>`
    <div class="card" style="margin:0">
      <span class="badge b-mcq">${esc(q.subject)}</span>
      <h3 style="margin:10px 0 14px">${esc(q.title)}</h3>
      ${q.attempt?`<div class="row"><span class="badge ${q.attempt.graded?'b-ok':'b-wait'}">${q.attempt.graded?'Result ready':'Awaiting teacher'}</span>
           <button class="sm ghost" onclick="go('result',{id:'${q.id}'})">View result</button></div>`
        :`<button onclick="go('attempt',{id:'${q.id}'})">Attempt Quiz</button>`}
    </div>`).join('')}</div>`
  :`<div class="card empty">No quizzes available yet. Please check back later.</div>`}`;
}

/* ---------- Student: attempt ---------- */
async function attemptView(id){
  let quiz;
  try{quiz=await api('/student/quizzes/'+id)}
  catch(e){if(e.status===409)return go('result',{id});throw e}
  app.innerHTML=`
  <div class="row between" style="margin-bottom:14px">
    <div><span class="badge b-mcq">${esc(quiz.subject)}</span><h2 style="margin:8px 0 0">${esc(quiz.title)}</h2></div>
    <button class="ghost sm" onclick="if(confirm('Leave quiz? Your answers will be lost.'))go('home')">← Exit</button>
  </div>
  <form id="qf" onsubmit="return submitQuiz(event,'${id}')">
  ${quiz.questions.map((q,i)=>`
    <div class="q">
      <div class="top"><b>Question ${i+1}</b>
        <span class="badge ${q.type==='mcq'?'b-mcq':'b-theory'}">${q.type==='mcq'?'MCQ · 1 mark':'Theory · '+q.marks+' marks'}</span></div>
      <p style="margin:6px 0 10px;white-space:pre-wrap">${esc(q.text)}</p>
      ${q.type==='mcq'?q.options.map((o,k)=>`
        <label class="opt" style="font-weight:400;margin:7px 0">
          <input type="radio" name="q${i}" value="${k}" onchange="this.closest('.q').querySelectorAll('.opt').forEach(e=>e.classList.remove('sel'));this.parentElement.classList.add('sel')">
          <span><b>${'ABCD'[k]}.</b> ${esc(o)}</span>
        </label>`).join('')
      :`<textarea name="q${i}" placeholder="Type your answer here..."></textarea>`}
    </div>`).join('')}
    <button type="submit" id="s_btn">Submit Quiz</button>
  </form>`;
  window.currentQuiz=quiz;
}
function submitQuiz(e,id){
  e.preventDefault();
  doSubmit(e.target,id);
  return false;
}
async function doSubmit(f,id){
  const quiz=window.currentQuiz;
  const answers=[];let blank=0;
  quiz.questions.forEach((q,i)=>{
    if(q.type==='mcq'){
      const r=f.querySelector(`input[name=q${i}]:checked`);
      answers.push(r?Number(r.value):null);if(!r)blank++;
    }else{
      const v=f.querySelector(`textarea[name=q${i}]`).value.trim();
      answers.push(v);if(!v)blank++;
    }
  });
  if(!confirm(blank?`${blank} question(s) unanswered. Submit anyway?`:'Submit your quiz? You cannot change answers later.'))return;
  const btn=document.getElementById('s_btn');btn.disabled=true;
  try{
    await api(`/student/quizzes/${id}/attempt`,{method:'POST',body:{answers}});
    toast('Quiz submitted');go('result',{id});
  }catch(e){
    toast(e.message);btn.disabled=false;
  }
}

/* ---------- Student: result ---------- */
async function resultView(id){
  const r=await api(`/student/quizzes/${id}/result`);
  const c=r.score;
  app.innerHTML=`
  <div class="row between" style="margin-bottom:14px">
    <h2 style="margin:0">${esc(r.title)}</h2>
    <button class="ghost sm" onclick="go('home')">← Back</button>
  </div>
  <div class="card">
    <p class="muted" style="margin:0 0 6px">${esc(r.subject)} · Submitted ${fmtDate(r.submittedAt)}</p>
    ${r.graded
      ?`<div class="score">${c.total} / ${c.max}</div>`
      :`<div class="score">${c.mcq} / ${c.mcqTotal} <span class="muted" style="font-size:1rem">MCQ score</span></div>`}
    <p class="muted">${r.hasTheory?(r.graded?`MCQ ${c.mcq}/${c.mcqTotal} · Theory ${c.thGot}/${c.thTotal}`:'Your theory answers are waiting for your teacher to grade them.'):'All questions were auto-graded.'}</p>
  </div>`;
}

/* ---------- Admin panel ---------- */
let adminTab='all';
async function adminView(){
  const {stats,users,attempts}=await api('/admin/overview');
  const list=adminTab==='all'?users:users.filter(u=>u.role===adminTab);

  const userRows=list.map((u,i)=>`<tr>
      <td>${i+1}</td>
      <td>${esc(u.name)}</td>
      <td>${esc(u.username)}</td>
      <td><span class="badge ${u.role==='teacher'?'b-mcq':'b-ok'}">${roleName(u.role)}</span></td>
      <td>${fmtDate(u.createdAt)}</td>
      <td>${fmtDate(u.lastLogin)}</td>
      <td>${u.loginCount}</td>
      <td>${u.activity} ${u.role==='teacher'?'quiz(zes) created':'quiz(zes) attempted'}</td>
      <td><button class="sm danger" onclick="delUser('${u.id}')">Delete</button></td>
    </tr>`).join('');

  const attRows=attempts.map(a=>`<tr>
      <td>${esc(a.student)}</td>
      <td>${esc(a.subject)}</td>
      <td>${esc(a.title)}</td>
      <td>${esc(a.teacher)}</td>
      <td><b>${a.score.total}/${a.score.max}</b></td>
      <td><span class="badge ${a.graded?'b-ok':'b-wait'}">${a.graded?'Graded':'Pending'}</span></td>
      <td>${fmtDate(a.submittedAt)}</td>
    </tr>`).join('');

  app.innerHTML=`
  <h2>🛡️ Admin Dashboard</h2>
  <div class="stats">
    <div class="stat"><b>${stats.users}</b>Total Users</div>
    <div class="stat"><b>${stats.teachers}</b>Teachers</div>
    <div class="stat"><b>${stats.students}</b>Students</div>
    <div class="stat"><b>${stats.totalLogins}</b>Total Logins</div>
    <div class="stat"><b>${stats.quizzes}</b>Quizzes</div>
    <div class="stat"><b>${stats.attempts}</b>Attempts</div>
  </div>

  <div class="card">
    <h3>👥 Users</h3>
    <div class="tabs">
      <button class="tab ${adminTab==='all'?'on':''}" onclick="adminTab='all';adminView()">All (${stats.users})</button>
      <button class="tab ${adminTab==='teacher'?'on':''}" onclick="adminTab='teacher';adminView()">Teachers (${stats.teachers})</button>
      <button class="tab ${adminTab==='student'?'on':''}" onclick="adminTab='student';adminView()">Students (${stats.students})</button>
    </div>
    ${list.length?`<div class="tablewrap"><table>
      <thead><tr><th>#</th><th>Name</th><th>Username</th><th>Role</th><th>Registered</th><th>Last login</th><th>Logins</th><th>Activity</th><th></th></tr></thead>
      <tbody>${userRows}</tbody></table></div>`
    :`<div class="empty">No users found.</div>`}
  </div>

  <div class="card">
    <h3>📋 All Quiz Attempts</h3>
    ${attRows?`<div class="tablewrap"><table>
      <thead><tr><th>Student</th><th>Subject</th><th>Quiz</th><th>Teacher</th><th>Marks</th><th>Status</th><th>Submitted</th></tr></thead>
      <tbody>${attRows}</tbody></table></div>`
    :`<div class="empty">No quiz has been attempted yet.</div>`}
  </div>`;
}
async function delUser(id){
  if(!confirm('Delete this user? Their quizzes / attempts will also be deleted.'))return;
  try{await api('/admin/users/'+id,{method:'DELETE'});toast('User deleted');adminView()}
  catch(e){toast(e.message)}
}

/* ---------- Start ---------- */
(async function init(){
  if(token){
    try{const u=await api('/me');setSession(token,u)}
    catch(e){setSession(null,null)}
  }
  route();
})();