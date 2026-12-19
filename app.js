import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword,
  signInWithEmailAndPassword, signOut, updateProfile,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase, ref, set, get, push, onValue, query, limitToLast,
  serverTimestamp, update, remove
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const authPanel = $("authPanel"), chatApp = $("chatApp");
const authForm = $("authForm"), authMessage = $("authMessage");
const messagesBox = $("messages"), roomList = $("roomList");
let authMode = "login", currentUser = null, currentProfile = null;
let currentRoom = "general", stopMessages = null, stopRooms = null;
let stopOnline = null, heartbeatTimer = null;
let app, auth, db;

const defaultRooms = {
  general: { name: "الاستراحة اليمنية", description: "حديث ودي يجمع الأصدقاء", order: 1 },
  sanaa: { name: "مجلس صنعاء", description: "مساحة للحديث عن صنعاء", order: 2 },
  aden: { name: "مجلس عدن", description: "أهل عدن ومحبوها", order: 3 },
  taiz: { name: "مجلس تعز", description: "أحاديث ومواضيع متنوعة", order: 4 }
};

function toast(message) {
  const el = $("toast"); el.textContent = message; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}
function showError(err) {
  const map = {
    "auth/email-already-in-use": "هذا البريد مسجل مسبقاً.",
    "auth/invalid-email": "صيغة البريد الإلكتروني غير صحيحة.",
    "auth/weak-password": "كلمة المرور يجب أن تكون 6 أحرف على الأقل.",
    "auth/invalid-credential": "البريد أو كلمة المرور غير صحيحة.",
    "auth/network-request-failed": "تحقق من اتصال الإنترنت ثم حاول مجدداً."
  };
  return map[err.code] || "حدث خطأ: " + (err.message || "حاول مرة أخرى.");
}
function isAdmin() { return ["owner", "admin"].includes(currentProfile?.role); }
function canModerate() { return ["owner", "admin", "moderator"].includes(currentProfile?.role); }
function safeText(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function timeLabel(ts) {
  if (!ts) return "الآن";
  return new Intl.DateTimeFormat("ar-YE", { hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
}
function roleLabel(role) {
  return ({owner:"المالك",admin:"مدير",moderator:"مشرف",member:"عضو"})[role] || "عضو";
}

try {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("ضع-")) {
    throw new Error("أكمل إعداد firebase-config.js أولاً.");
  }
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
} catch (e) {
  authPanel.classList.remove("hidden");
  authMessage.textContent = e.message;
}

document.querySelectorAll("[data-auth-mode]").forEach(btn => btn.addEventListener("click", () => {
  authMode = btn.dataset.authMode;
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === btn));
  $("displayName").parentElement.classList.toggle("hidden", authMode === "login");
  $("authSubmit").textContent = authMode === "login" ? "دخول" : "إنشاء الحساب";
  $("password").setAttribute("autocomplete", authMode === "login" ? "current-password" : "new-password");
  authMessage.textContent = "";
}));
$("displayName").parentElement.classList.add("hidden");

authForm.addEventListener("submit", async (e) => {
  e.preventDefault(); if (!auth) return;
  const email = $("email").value.trim(), password = $("password").value;
  const name = $("displayName").value.trim();
  authMessage.textContent = "جارٍ تنفيذ الطلب...";
  try {
    if (authMode === "register") {
      if (name.length < 2) throw new Error("اكتب اسماً من حرفين على الأقل.");
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(cred.user, { displayName: name });
      await set(ref(db, `users/${cred.user.uid}`), {
        displayName: name, role: "member", createdAt: serverTimestamp(), banned: false
      });
      await set(ref(db, `presence/${cred.user.uid}`), { name, online: true, lastSeen: serverTimestamp() });
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    authMessage.textContent = "";
  } catch (err) { authMessage.textContent = showError(err); }
});

if (auth) onAuthStateChanged(auth, async (user) => {
  if (!user || !db) {
    currentUser = null; currentProfile = null;
    authPanel.classList.remove("hidden"); chatApp.classList.add("hidden");
    $("logoutBtn").classList.add("hidden"); cleanupListeners(); return;
  }
  currentUser = user;
  try {
    const snap = await get(ref(db, `users/${user.uid}`));
    if (!snap.exists()) {
      await set(ref(db, `users/${user.uid}`), {
        displayName: user.displayName || "عضو جديد", role: "member",
        createdAt: serverTimestamp(), banned: false
      });
    }
    const profileSnap = await get(ref(db, `users/${user.uid}`));
    currentProfile = profileSnap.val();
    if (currentProfile.banned) { await signOut(auth); toast("هذا الحساب موقوف من الإدارة."); return; }
    await ensureRooms();
    authPanel.classList.add("hidden"); chatApp.classList.remove("hidden");
    $("logoutBtn").classList.remove("hidden");
    $("myName").textContent = currentProfile.displayName || user.displayName || "عضو";
    $("myAvatar").textContent = ($("myName").textContent.trim()[0] || "؟");
    $("myRole").textContent = roleLabel(currentProfile.role);
    $("adminPanel").classList.toggle("hidden", !canModerate());
    $("addRoomBtn").classList.toggle("hidden", !canModerate());
    $("connectionState").textContent = "● متصل"; $("connectionState").classList.add("online");
    subscribeRooms(); subscribePresence(); startPresence();
    selectRoom(currentRoom);
  } catch (err) { toast(showError(err)); }
});

async function ensureRooms() {
  const snap = await get(ref(db, "rooms"));
  if (!snap.exists()) await set(ref(db, "rooms"), defaultRooms);
}
function cleanupListeners() {
  if (stopMessages) stopMessages(); if (stopRooms) stopRooms(); if (stopOnline) stopOnline();
  stopMessages = stopRooms = stopOnline = null;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
}
function startPresence() {
  const presenceRef = ref(db, `presence/${currentUser.uid}`);
  const updatePresence = () => set(presenceRef, {
    name: currentProfile.displayName || "عضو", online: true, lastSeen: serverTimestamp()
  });
  updatePresence();
  heartbeatTimer = setInterval(updatePresence, 45000);
  window.addEventListener("pagehide", () => {
    // تحديث best-effort؛ إغلاق الصفحة لا يضمن تنفيذ الطلب في كل المتصفحات.
    set(presenceRef, { name: currentProfile.displayName || "عضو", online: false, lastSeen: serverTimestamp() });
  }, { once: true });
}

function subscribePresence() {
  const list = $("onlineUsersList");
  const countEl = $("onlineMembersCount");

  stopOnline = onValue(ref(db, "presence"), snap => {
    const cutoff = Date.now() - 90000;

    const users = Object.entries(snap.val() || {})
      .filter(([uid, p]) =>
        p.online === true &&
        Number(p.lastSeen) > cutoff
      );

    countEl.textContent = String(users.length);
    list.innerHTML = "";

    if (!users.length) {
      list.textContent = "لا يوجد أعضاء متصلون الآن";
      return;
    }

    users.forEach(([uid, user]) => {
      const row = document.createElement("div");
      row.className = "online-user";

      const avatar = document.createElement("span");
      avatar.className = "online-avatar";
      avatar.textContent = (user.name || "؟").charAt(0);

      const name = document.createElement("span");
      name.textContent = user.name || "عضو";

      const status = document.createElement("small");
      status.textContent = "متصل الآن";

      row.append(avatar, name, status);
      list.appendChild(row);
    });
  });
}
function subscribeRooms() {
  stopRooms = onValue(ref(db, "rooms"), snap => {
    const rooms = snap.val() || {};
    roomList.innerHTML = "";
    Object.entries(rooms).sort((a,b) => (a[1].order || 99) - (b[1].order || 99)).forEach(([id, room]) => {
      const btn = document.createElement("button");
      btn.className = "room-item" + (id === currentRoom ? " active" : "");
      btn.textContent = room.name || id;
      btn.addEventListener("click", () => selectRoom(id));
      roomList.appendChild(btn);
    });
    document.querySelectorAll(".room-item").forEach(btn => btn.classList.toggle("active", btn.textContent === $("currentRoomName").textContent));
  });
}
function selectRoom(roomId) {
  currentRoom = roomId;
  const roomRef = ref(db, `rooms/${roomId}`);
  get(roomRef).then(s => {
    if (!s.exists()) return;
    $("currentRoomName").textContent = s.val().name;
    $("currentRoomDesc").textContent = s.val().description || "غرفة دردشة عامة";
  });
  document.querySelectorAll(".room-item").forEach(btn => btn.classList.toggle("active", btn.textContent === $("currentRoomName").textContent));
  if (stopMessages) stopMessages();
  messagesBox.innerHTML = '<div class="empty-state">جارٍ تحميل الرسائل...</div>';
  const messagesQuery = query(ref(db, `messages/${roomId}`), limitToLast(100));
  stopMessages = onValue(messagesQuery, snap => {
    const data = snap.val() || {};
    const entries = Object.entries(data).sort((a,b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    messagesBox.innerHTML = "";
    if (!entries.length) messagesBox.innerHTML = '<div class="empty-state">لا توجد رسائل بعد. ابدأ الحديث برسالة طيبة.</div>';
    entries.forEach(([id, msg]) => renderMessage(id, msg));
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }, err => toast("تعذر تحميل الرسائل: " + err.message));
}
function userBubbleColor(uid = "") {
  const colors = [
    ["#e5eee9", "#24594e", "#c8d9d0"],
    ["#f5e9df", "#80543b", "#e6cbbb"],
    ["#e9e8f5", "#55518b", "#d0cfea"],
    ["#f4e8ed", "#874c67", "#e7cbd7"],
    ["#e8eef7", "#3e5d83", "#cbd8e9"],
    ["#f3efdf", "#76642d", "#e5dbb8"],
    ["#e5f0f0", "#376b70", "#c6dddd"]
  ];

  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  }
  return colors[hash % colors.length];
}

function renderMessage(id, msg) {
  const row = document.createElement("div");
  row.className = "message-row";

  if (msg.uid === currentUser.uid) {
    row.classList.add("my-message-row");
  }

  const avatar = document.createElement("div");
  avatar.className = "message-avatar";

if (msg.photoURL && /^(https?:\/\/|data:image\/)/i.test(msg.photoURL)) {
    const img = document.createElement("img");
    img.src = msg.photoURL;
    img.alt = "صورة المستخدم";
    avatar.appendChild(img);
  } else {
    avatar.textContent = (msg.name || "؟").trim()[0] || "؟";
  }

  const item = document.createElement("article");
  item.className = "message" + (msg.uid === currentUser.uid ? " mine" : "");

  const [bg, nameColor, borderColor] = userBubbleColor(msg.uid || msg.name);

  item.style.setProperty("--bubble-color", bg);
  item.style.setProperty("--bubble-name", nameColor);
  item.style.setProperty("--bubble-border", borderColor);

  const meta = document.createElement("div");
  meta.className = "message-meta";

  const identity = document.createElement("div");
  identity.className = "message-identity";

  const name = document.createElement("strong");
  name.textContent = msg.name || "عضو";

  const rank = document.createElement("small");
  rank.className = "message-rank";
  rank.textContent = roleLabel(msg.role || "member");

  identity.append(name, rank);

  const time = document.createElement("time");
  time.textContent = timeLabel(msg.createdAt);

  meta.append(identity, time);

  const body = document.createElement("div");
  body.className = "message-body";
  body.textContent = msg.text || "";

  item.append(meta, body);

  row.append(avatar, item);

  if (canModerate() && msg.uid !== currentUser.uid) {
    const removeBtn = document.createElement("button");
    removeBtn.className = "btn btn-quiet";
    removeBtn.textContent = "حذف";
    removeBtn.style.cssText = "padding:3px 7px;margin-top:5px;color:#a84343";

    removeBtn.addEventListener("click", async () => {
      if (confirm("حذف هذه الرسالة؟")) {
        await remove(ref(db, `messages/${currentRoom}/${id}`));
      }
    });

    item.append(removeBtn);
  }

  messagesBox.appendChild(row);
}
$("messageInput").addEventListener("input", e => $("charCount").textContent = `${e.target.value.length} / 1200`);
$("messageForm").addEventListener("submit", async e => {
  e.preventDefault();
  const input = $("messageInput"), text = input.value.trim();
  if (!text || !currentUser) return;
  if (currentProfile.banned) return toast("حسابك موقوف.");
  try {
     await push(ref(db, `messages/${currentRoom}`), {
  uid: currentUser.uid,
  name: currentProfile.displayName || "عضو",
  photoURL: currentProfile.photoURL || "",
  role: currentProfile.role || "member",
  text,
  createdAt: serverTimestamp()
});
    input.value = ""; $("charCount").textContent = "0 / 1200"; input.focus();
  } catch (err) { toast("لم تُرسل الرسالة: " + err.message); }
});
$("logoutBtn").addEventListener("click", async () => {
  if (currentUser) await set(ref(db, `presence/${currentUser.uid}`), {
    name: currentProfile?.displayName || "عضو", online: false, lastSeen: serverTimestamp()
  });
  await signOut(auth);
});
$("addRoomBtn").addEventListener("click", () => $("roomDialog").showModal());
$("roomForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!canModerate()) return;
  const name = $("newRoomName").value.trim(), description = $("newRoomDesc").value.trim();
  if (name.length < 2) return toast("اسم الغرفة قصير.");
  const id = "room_" + Date.now().toString(36);
  try {
    const countSnap = await get(ref(db, "rooms"));
    const order = Object.keys(countSnap.val() || {}).length + 1;
    await set(ref(db, `rooms/${id}`), { name, description, order, createdBy: currentUser.uid, createdAt: serverTimestamp() });
    $("roomDialog").close(); $("roomForm").reset(); selectRoom(id); toast("تم إنشاء الغرفة.");
  } catch (err) { toast("تعذر إنشاء الغرفة: " + err.message); }
});
$("manageUsersBtn").addEventListener("click", openUsers);
$("closeUsersBtn").addEventListener("click", () => $("usersDialog").close());
async function openUsers() {
  if (!canModerate()) return;
  $("usersDialog").showModal(); $("usersList").textContent = "جارٍ تحميل الأعضاء...";
  const snap = await get(ref(db, "users")), users = snap.val() || {};
  $("usersList").innerHTML = "";
  Object.entries(users).forEach(([uid, u]) => {
    const row = document.createElement("div"); row.className = "user-row";
    const name = document.createElement("div"); name.className = "user-name";
    name.textContent = u.displayName || "عضو"; const sub = document.createElement("small");
    sub.textContent = roleLabel(u.role) + (u.banned ? " • موقوف" : ""); name.appendChild(sub);
    row.appendChild(name);
    if (currentProfile.role === "owner" && uid !== currentUser.uid) {
      const select = document.createElement("select");
      ["member","moderator","admin"].forEach(role => {
        const opt = document.createElement("option"); opt.value = role; opt.textContent = roleLabel(role); opt.selected = (u.role || "member") === role; select.appendChild(opt);
      });
      select.addEventListener("change", async () => {
        await update(ref(db, `users/${uid}`), { role: select.value }); toast("تم تحديث الصلاحية.");
      });
      row.appendChild(select);
      const ban = document.createElement("button"); ban.className = "btn btn-quiet";
      ban.textContent = u.banned ? "فك الإيقاف" : "إيقاف";
      ban.addEventListener("click", async () => {
        await update(ref(db, `users/${uid}`), { banned: !u.banned });
        toast(u.banned ? "تم فك الإيقاف." : "تم إيقاف الحساب."); openUsers();
      });
      row.appendChild(ban);
    }
    $("usersList").appendChild(row);
  });
}
$("editProfileBtn").addEventListener("click", () => {
  $("profileName").value = currentProfile.displayName || "";
  $("profilePhotoURL").value = currentProfile.photoURL || "";
  $("profileBio").value = currentProfile.bio || "";
  $("profileDialog").showModal();
});

$("closeProfileBtn").addEventListener("click", () => {
  $("profileDialog").close();
});

$("profileForm").addEventListener("submit", async e => {
  e.preventDefault();

  const name = $("profileName").value.trim();
  const photo = $("profilePhotoURL").value.trim();
  const bio = $("profileBio").value.trim();

  if (name.length < 2 || name.length > 24)
    return toast("الاسم يجب أن يكون بين حرفين و24 حرفاً.");

  if (photo) {
    try {
      const url = new URL(photo);
      if (!["http:", "https:"].includes(url.protocol))
        throw new Error();
    } catch {
      return toast("رابط الصورة غير صحيح.");
    }
  }

  try {
    await update(ref(db, `users/${currentUser.uid}`), {
      displayName: name,
      photoURL: photo,
      bio: bio
    });

    await updateProfile(currentUser, {
      displayName: name,
      photoURL: photo || null
    });

    currentProfile.displayName = name;
    currentProfile.photoURL = photo;
    currentProfile.bio = bio;

    $("myName").textContent = name;
    $("myAvatar").textContent = name[0];

    await update(ref(db, `presence/${currentUser.uid}`), {
      name: name,
      online: true,
      lastSeen: serverTimestamp()
    });

    $("profileDialog").close();
    toast("تم حفظ بيانات حسابك بنجاح.");
  } catch (err) {
    toast(showError(err));
  }
});

$("passwordForm").addEventListener("submit", async e => {
  e.preventDefault();

  const oldPassword = $("currentPassword").value;
  const newPassword = $("newPassword").value;

  if (newPassword.length < 6)
    return toast("كلمة المرور الجديدة يجب ألا تقل عن 6 أحرف.");

  try {
    const credential = EmailAuthProvider.credential(
      currentUser.email,
      oldPassword
    );

    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, newPassword);

    $("passwordForm").reset();
    toast("تم تغيير كلمة المرور بنجاح.");
  } catch (err) {
    if (err.code === "auth/wrong-password" ||
        err.code === "auth/invalid-credential") {
      toast("كلمة المرور الحالية غير صحيحة.");
    } else {
      toast(showError(err));
    }
  }
});

$("editProfileBtn").addEventListener("click", () => {
  $("profileName").value = currentProfile.displayName || "";
  $("profilePhotoFile").value = "";
  $("profileBio").value = currentProfile.bio || "";
  $("profileDialog").showModal();
});

$("closeProfileBtn").addEventListener("click", () => {
  $("profileDialog").close();
});

$("profileForm").addEventListener("submit", async (e) => {
  e.preventDefault();

  const name = $("profileName").value.trim();
  const bio = $("profileBio").value.trim();
  const file = $("profilePhotoFile").files[0];

  if (name.length < 2) {
    return toast("الاسم قصير جدًا.");
  }

  try {
    let photoURL = currentProfile.photoURL || "";

    if (file) {
      if (!file.type.startsWith("image/")) {
        return toast("اختر صورة صحيحة.");
      }

      if (file.size > 5 * 1024 * 1024) {
        return toast("حجم الصورة كبير، اختر صورة أصغر.");
      }

      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");

      const scale = Math.min(360 / bitmap.width, 360 / bitmap.height, 1);

      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);

      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();

      const blob = await new Promise(resolve =>
        canvas.toBlob(resolve, "image/jpeg", 0.65)
      );

      if (!blob) throw new Error("تعذر ضغط الصورة");

      photoURL = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }

    await updateProfile(currentUser, {
      displayName: name
    });

    await update(ref(db, `users/${currentUser.uid}`), {
      displayName: name,
      photoURL,
      bio
    });

    currentProfile = {
      ...currentProfile,
      displayName: name,
      photoURL,
      bio
    };

    $("myName").textContent = name;
    $("myAvatar").textContent = name[0];

    await update(ref(db, `presence/${currentUser.uid}`), {
      name,
      photoURL,
      lastSeen: serverTimestamp()
    });

    $("profileDialog").close();
    toast("تم تحديث بيانات حسابك بنجاح.");

  } catch (err) {
    toast(showError(err));
  }
});

$("passwordForm").addEventListener("submit", async (e) => {
  e.preventDefault();

  const oldPassword = $("currentPassword").value;
  const newPassword = $("newPassword").value;

  if (newPassword.length < 6)
    return toast("كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.");

  try {
    const credential = EmailAuthProvider.credential(
      currentUser.email,
      oldPassword
    );

    await reauthenticateWithCredential(currentUser, credential);
    await updatePassword(currentUser, newPassword);

    $("passwordForm").reset();
    toast("تم تغيير كلمة المرور بنجاح.");
  } catch (err) {
    toast(showError(err));
  }
});
