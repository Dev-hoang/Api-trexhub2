const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
let me = null, bosses = [], users = [];
const titles = {overview:"Tổng quan",bosses:"Boss Manager",files:"File Manager",webhooks:"Webhook Manager",users:"User Manager",admins:"Admin Manager",api:"API Manager",storage:"Private Storage",logs:"Activity Logs",settings:"Settings"};
const tabPermission = {bosses:"boss.manage",files:"files.read",webhooks:"webhooks.manage",users:"users.read",logs:"logs.read"};
const allPermissions = ["files.read","files.upload","files.delete","boss.manage","webhooks.manage","users.read","logs.read"];
function getCookie(name){return document.cookie.split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1)||""}
async function api(url, opts={}) {
  const method = (opts.method || "GET").toUpperCase();
  const headers = new Headers(opts.headers || {});
  if (!["GET","HEAD","OPTIONS"].includes(method)) headers.set("X-CSRF-Token", decodeURIComponent(getCookie("th_csrf")));
  const res = await fetch(url, {credentials:"same-origin", ...opts, headers});
  const type = res.headers.get("content-type") || "";
  const data = type.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function toast(msg){const el=$("#toast");el.textContent=msg;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2800)}
function notice(msg){const el=$("#notice");el.textContent=msg;el.classList.remove("hidden")}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function has(permission){return !!me && (me.role==="owner" || (me.permissions||[]).includes("*") || (me.permissions||[]).includes(permission))}
function showApp(user){
  me=user; $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#sideName").textContent=user.username; $("#sideRole").textContent=user.role.toUpperCase(); $("#roleChip").textContent=user.role.toUpperCase();
  $$(".owner-only").forEach(x=>x.classList.toggle("hidden",user.role!=="owner"));
  $$(".nav-item").forEach(x=>{const tab=x.dataset.tab;const allowed=tab==="overview"||tab==="api"||tab==="storage"||tab==="admins"&&user.role==="owner"||tab==="settings"&&user.role==="owner"||!tabPermission[tab]||has(tabPermission[tab]);x.classList.toggle("hidden",!allowed)});
  ["bossForm","uploadForm","webhookForm","adminForm"].forEach(id=>{const el=$("#"+id);if(el)el.classList.toggle("hidden",id==="bossForm"?!has("boss.manage"):id==="uploadForm"?!has("files.upload"):id==="webhookForm"?!has("webhooks.manage"):user.role!=="owner")});
  loadAll();
}
function showLogin(){$("#app").classList.add("hidden");$("#login").classList.remove("hidden")}
function go(tab){if(!titles[tab])return;if(tabPermission[tab]&&!has(tabPermission[tab])||["admins","settings"].includes(tab)&&me?.role!=="owner")return notice("Tài khoản hiện tại không có quyền truy cập mục này.");$$(".panel").forEach(x=>x.classList.toggle("active",x.id===tab));$$(".nav-item").forEach(x=>x.classList.toggle("active",x.dataset.tab===tab));$("#pageTitle").textContent=titles[tab];loadTab(tab)}
async function loadAll(){await loadDashboard();for(const tab of ["bosses","files","users","webhooks","logs"])if(tab==="users"?has("users.read"):tab==="bosses"?has("boss.manage"):tab==="files"?has("files.read"):tab==="webhooks"?has("webhooks.manage"):has("logs.read"))await loadTab(tab);checkApi()}
async function loadDashboard(){try{const d=await api("/api/dashboard");$("#statUsers").textContent=d.stats.users;$("#statAdmins").textContent=d.stats.admins;$("#statFiles").textContent=d.stats.files;$("#statBosses").textContent=d.stats.bosses;$("#recentLogs").innerHTML=table(["Thời gian","Người dùng","Hoạt động"],d.recent.map(x=>[esc(new Date(x.at).toLocaleString()),esc(x.actor),esc(x.action)]));}catch(e){toast(e.message)}}
function table(head,rows){if(!rows.length)return '<p class="muted">Chưa có dữ liệu.</p>';return `<table class="table"><thead><tr>${head.map(x=>`<th>${esc(x)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(x=>`<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table>`}
async function loadTab(tab){try{
 if(tab==="bosses"){
  bosses=await api("/api/bosses");
  $("#bossList").innerHTML=bosses.map(b=>`<div class="row-item"><div><b>${esc(b.name)}</b><small>${new Date(b.createdAt).toLocaleString()} · ${b.enabled?"Đang bật":"Đang tắt"}</small></div><div><button class="secondary" data-toggle-boss="${b.id}" data-enabled="${b.enabled}">${b.enabled?"Tắt":"Bật"}</button> <button class="danger" data-del-boss="${b.id}">Xóa</button></div></div>`).join("")||'<p class="muted">Chưa có Boss.</p>';
  $("#webhookBoss").innerHTML=bosses.map(b=>`<option value="${b.id}">${esc(b.name)}</option>`).join("");
 }
 if(tab==="files"){
  const files=await api("/api/files");
  $("#fileList").innerHTML=table(["Tên tệp","Phân loại","Dung lượng","Người tải","Thao tác"],files.map(f=>[esc(f.name),esc(f.category),(f.size/1024).toFixed(1)+" KB",esc(f.uploadedBy),`<button class="text-btn" data-download="${f.id}">Tải</button> ${has("files.delete")?`<button class="danger" data-del-file="${f.id}">Xóa</button>`:""}`]));
 }
 if(tab==="users"||tab==="admins"){
  users=await api("/api/users"); const admins=users.filter(u=>u.role==="admin");
  const html=list=>list.map(u=>`<div class="row-item"><div><b>${esc(u.username)}</b><small>${u.role.toUpperCase()} · ${u.active?"Đang hoạt động":"Đã khóa"}</small></div>${u.role==="admin"&&me.role==="owner"?`<div><button class="secondary" data-edit-perms="${u.id}">Sửa quyền</button> <button class="secondary" data-toggle-user="${u.id}" data-active="${u.active}">${u.active?"Khóa":"Mở khóa"}</button> <button class="danger" data-del-user="${u.id}">Xóa</button></div>`:""}</div>`).join("")||'<p class="muted">Chưa có tài khoản.</p>';
  $("#userList").innerHTML=html(users); $("#adminList").innerHTML=html(admins);
 }
 if(tab==="webhooks"){
  if(!bosses.length) bosses=await api("/api/bosses/options");
  $("#webhookBoss").innerHTML=bosses.map(b=>`<option value="${b.id}">${esc(b.name)}</option>`).join("");
  const ws=await api("/api/webhooks"); $("#webhookList").innerHTML=ws.map(w=>`<div class="row-item"><div><b>${esc(w.label)}</b><small>Webhook đã cấu hình · URL được ẩn</small></div><button class="danger" data-del-webhook="${w.id}">Xóa</button></div>`).join("")||'<p class="muted">Chưa cấu hình Webhook.</p>';
 }
 if(tab==="logs"){
  const logs=await api("/api/logs"); $("#logList").innerHTML=table(["Thời gian","Tài khoản","Hành động","Chi tiết"],logs.map(x=>[esc(new Date(x.at).toLocaleString()),esc(x.actor),esc(x.action),esc(x.detail)]));
 }
 }catch(e){if(e.message.includes("403"))notice("Tài khoản hiện tại không được cấp quyền xem mục này.");else toast(e.message)}}
async function checkApi(){try{const d=await api("/api/upstream/status");const label=d.reachable?`Có phản hồi (HTTP ${d.status})`:"Chưa kết nối";$("#apiSummary").textContent=label+" · "+d.note;$("#apiState").textContent=label}catch(e){$("#apiSummary").textContent=e.message}}
$("#loginForm").addEventListener("submit",async e=>{e.preventDefault();$("#loginError").textContent="";try{const d=await api("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});showApp(d.user)}catch(err){$("#loginError").textContent=err.message}});
$("#logout").onclick=async()=>{try{await api("/api/auth/logout",{method:"POST"});showLogin()}catch(e){toast(e.message)}};
$("#nav").addEventListener("click",e=>{const b=e.target.closest("[data-tab]");if(b)go(b.dataset.tab)});
document.addEventListener("click",async e=>{const goBtn=e.target.closest("[data-go]");if(goBtn)go(goBtn.dataset.go);try{
 const delBoss=e.target.closest("[data-del-boss]");if(delBoss&&confirm("Xóa Boss này? Webhook gắn với Boss cũng sẽ bị xóa.")){await api("/api/bosses/"+delBoss.dataset.delBoss,{method:"DELETE"});toast("Đã xóa Boss");loadAll()}
 const toggleBoss=e.target.closest("[data-toggle-boss]");if(toggleBoss){await api("/api/bosses/"+toggleBoss.dataset.toggleBoss,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled:toggleBoss.dataset.enabled!=="true"})});loadTab("bosses");toast("Đã cập nhật Boss")}
 const delFile=e.target.closest("[data-del-file]");if(delFile&&confirm("Xóa tệp này?")){await api("/api/files/"+delFile.dataset.delFile,{method:"DELETE"});toast("Đã xóa tệp");loadTab("files");loadDashboard()}
 const down=e.target.closest("[data-download]");if(down)location.href="/api/files/"+down.dataset.download+"/download";
 const delUser=e.target.closest("[data-del-user]");if(delUser&&confirm("Xóa tài khoản Admin?")){await api("/api/users/"+delUser.dataset.delUser,{method:"DELETE"});toast("Đã xóa Admin");loadTab("admins");loadDashboard()}
 const toggle=e.target.closest("[data-toggle-user]");if(toggle){await api("/api/users/"+toggle.dataset.toggleUser,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({active:toggle.dataset.active!=="true"})});toast("Đã cập nhật trạng thái");loadTab("admins");loadTab("users")}
 const edit=e.target.closest("[data-edit-perms]");if(edit){const u=users.find(x=>x.id===edit.dataset.editPerms);if(!u)return;const answer=prompt("Nhập các quyền, cách nhau bằng dấu phẩy:\n"+allPermissions.join(", "),(u.permissions||[]).join(", "));if(answer===null)return;const permissions=answer.split(",").map(x=>x.trim()).filter(x=>allPermissions.includes(x));await api("/api/users/"+u.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({permissions})});toast("Đã cập nhật quyền Admin");loadTab("admins");loadTab("users")}
 const delWh=e.target.closest("[data-del-webhook]");if(delWh&&confirm("Xóa cấu hình Webhook?")){await api("/api/webhooks/"+delWh.dataset.delWebhook,{method:"DELETE"});loadTab("webhooks");toast("Đã xóa Webhook")}
 }catch(err){toast(err.message)}});
$("#bossForm").onsubmit=async e=>{e.preventDefault();try{await api("/api/bosses",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:new FormData(e.target).get("name")})});e.target.reset();loadAll();toast("Đã thêm Boss")}catch(x){toast(x.message)}};
$("#uploadForm").onsubmit=async e=>{e.preventDefault();const fd=new FormData(e.target);const files=$("#fileInput").files;if(!files.length)return;if([...files].some(f=>f.size>20*1024*1024)){toast("Mỗi tệp tối đa 20 MB.");return}$("#uploadStatus").textContent="Đang upload…";try{const d=await api("/api/files",{method:"POST",body:fd});$("#uploadStatus").textContent=`Đã upload ${d.files.length} tệp.`;e.target.reset();loadTab("files");loadDashboard()}catch(x){$("#uploadStatus").textContent=x.message}};
$("#adminForm").onsubmit=async e=>{e.preventDefault();const fd=new FormData(e.target);const permissions=fd.getAll("permissions");try{await api("/api/users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:fd.get("username"),password:fd.get("password"),permissions})});e.target.reset();loadTab("admins");loadDashboard();toast("Đã tạo Admin")}catch(x){toast(x.message)}};
$("#webhookForm").onsubmit=async e=>{e.preventDefault();const fd=new FormData(e.target);try{await api("/api/webhooks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(fd))});e.target.reset();loadTab("webhooks");toast("Đã lưu Webhook")}catch(x){toast(x.message)}};
$("#checkApi").onclick=$("#checkApi2").onclick=checkApi;$("#refreshFiles").onclick=()=>loadTab("files");$("#refreshLogs").onclick=()=>loadTab("logs");
(async()=>{try{const d=await api("/api/me");showApp(d.user)}catch{showLogin()}})();
