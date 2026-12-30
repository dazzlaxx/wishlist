const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById("app");
const params = new URLSearchParams(location.search);

// ---------- помощники ----------
// Текст пользователей вставляется только как текст, а не как HTML: это защита от вредного кода.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}
function show(...nodes) { app.replaceChildren(...nodes.filter(Boolean)); }
function toast(text) {
  const t = document.getElementById("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(t.timer);
  t.timer = setTimeout(() => t.classList.remove("show"), 3500);
}
async function run(query) {
  const { data, error } = await query;
  if (error) { toast("Ошибка: " + error.message); throw error; }
  return data;
}
function onSubmit(form, handler) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = form.querySelector("[type=submit]");
    button.disabled = true;
    try { await handler(); } finally { button.disabled = false; }
  });
}
function field(label, props, tag = "input") {
  const input = el(tag, props);
  return [el("label", {}, label, input), input];
}
function safeUrl(value) {
  const v = value.trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : "https://" + v;
}
// Секретный код гостя: по нему только он может отменить свою бронь
function guestToken() {
  let token = null;
  try { token = localStorage.getItem("guestToken"); } catch {}
  if (!token) {
    token = guestToken.memory || crypto.randomUUID();
    try { localStorage.setItem("guestToken", token); } catch {}
  }
  return (guestToken.memory = token);
}
function confetti() {
  for (let i = 0; i < 24; i++) {
    const piece = el("span", { className: "confetti", textContent: ["🎉", "✨", "🎁", "💙"][i % 4] });
    piece.style.left = Math.random() * 100 + "vw";
    piece.style.animationDelay = Math.random() * 0.6 + "s";
    document.body.append(piece);
    setTimeout(() => piece.remove(), 3000);
  }
}
function giftCard(gift, index, ...actions) {
  const photo = el("div", { className: "photo", textContent: "🎁" });
  if (gift.image_url) {
    const img = el("img", { src: gift.image_url, alt: gift.title, loading: "lazy", referrerPolicy: "no-referrer" });
    img.onerror = () => photo.replaceChildren("🎁");
    photo.replaceChildren(img);
  }
  const card = el("article", { className: "card" }, photo,
    el("div", { className: "body" },
      gift.booked && el("span", { className: "badge", textContent: gift.mine ? "💙 Вы забронировали" : "🔒 Уже забронирован" }),
      el("h3", { textContent: gift.title }),
      gift.price && el("div", { className: "price", textContent: gift.price }),
      gift.note && el("div", { className: "muted text", textContent: gift.note }),
      el("div", { className: "row" },
        gift.url && el("a", { className: "btn ghost", href: gift.url, target: "_blank", rel: "noopener noreferrer", textContent: "Открыть в магазине ↗" }),
        ...actions)));
  if (gift.booked && !gift.mine) card.classList.add("booked");
  card.style.animationDelay = Math.min(index * 0.08, 0.8) + "s";
  return card;
}

// Фото с телефона часто весят много: уменьшаем до 1600 px перед загрузкой
async function shrink(photo) {
  if (photo.type === "image/gif") return photo;
  try {
    const bitmap = await createImageBitmap(photo);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && photo.size < 1024 * 1024) return photo;
    const canvas = el("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    return blob || photo;
  } catch {
    return photo;
  }
}
async function uploadPhoto(original, userId) {
  const photo = await shrink(original);
  if (photo.size > 5 * 1024 * 1024) { toast("Фото больше 5 МБ 🙈"); return null; }
  const path = `${userId}/${crypto.randomUUID()}`;
  await run(db.storage.from("photos").upload(path, photo, { contentType: photo.type }));
  return db.storage.from("photos").getPublicUrl(path).data.publicUrl;
}
function avatar(src, className = "avatar") {
  const box = el("div", { className, textContent: "🎁" });
  if (src) {
    const img = el("img", { src, alt: "" });
    img.onerror = () => box.replaceChildren("🎁");
    box.replaceChildren(img);
  }
  return box;
}

// ---------- вход и регистрация ----------
function authPage() {
  const [emailLabel, email] = field("Почта", { type: "email", required: true, autocomplete: "email" });
  const [passLabel, password] = field("Пароль (минимум 6 символов)", { type: "password", required: true, minLength: 6, autocomplete: "current-password" });
  const signUp = el("button", { type: "button", className: "ghost", textContent: "Создать аккаунт" });
  const form = el("form", {}, emailLabel, passLabel, el("button", { type: "submit", textContent: "Войти" }), signUp);
  const creds = () => ({ email: email.value.trim(), password: password.value });

  onSubmit(form, async () => { await run(db.auth.signInWithPassword(creds())); location.reload(); });
  signUp.onclick = async () => {
    if (!form.reportValidity()) return;
    const data = await run(db.auth.signUp(creds()));
    if (data.session) location.reload();
    else toast("Проверьте почту и подтвердите регистрацию 💌");
  };
  show(el("div", { className: "panel narrow" },
    el("h1", { textContent: "Привет! ✨" }),
    el("p", { className: "muted", textContent: "Соберите желания в одном месте и поделитесь ссылкой с друзьями." }), form));
}

// ---------- мои вишлисты ----------
async function homePage() {
  const lists = await run(db.from("wishlists").select("*").order("created_at"));
  const [label, title] = field("Название нового вишлиста", { required: true, maxLength: 100, placeholder: "День рождения 🎂" });
  const form = el("form", {}, label, el("button", { type: "submit", textContent: "Создать" }));
  onSubmit(form, async () => {
    const row = await run(db.from("wishlists").insert({ title: title.value.trim() }).select().single());
    location.search = "?edit=" + row.id;
  });
  show(
    el("h1", { textContent: "Мои вишлисты 💙" }),
    lists.length
      ? el("ul", { className: "list" }, ...lists.map((w) =>
          el("li", {}, el("div", { className: "row" }, avatar(w.avatar_url, "avatar small"), el("strong", { textContent: w.title })), el("a", { className: "btn", href: "?edit=" + w.id, textContent: "Открыть" }))))
      : el("p", { className: "muted", textContent: "Пока пусто. Создайте первый вишлист!" }),
    el("div", { className: "panel" }, form));
}

// ---------- редактирование ----------
async function editPage(id, userId) {
  const list = await run(db.from("wishlists").select("*").eq("id", id).maybeSingle());
  if (!list) return show(el("p", { className: "center", textContent: "Вишлист не найден 🙈" }));
  const gifts = await run(db.from("gifts").select("*").eq("wishlist_id", id).order("created_at"));
  const points = await run(db.from("pickup_points").select("*").eq("wishlist_id", id).order("created_at"));
  const reload = () => editPage(id, userId);
  const shareLink = location.origin + location.pathname + "?id=" + id;

  const share = el("button", { textContent: "Скопировать ссылку для друзей 🔗" });
  share.onclick = async () => {
    try { await navigator.clipboard.writeText(shareLink); toast("Ссылка скопирована ✨"); }
    catch { prompt("Скопируйте ссылку:", shareLink); }
  };
  const removeList = el("button", { className: "ghost", textContent: "Удалить вишлист" });
  removeList.onclick = async () => {
    if (!confirm("Удалить вишлист со всеми подарками?")) return;
    await run(db.from("wishlists").delete().eq("id", id));
    location.search = "";
  };

  // название и описание
  const [tl, title] = field("Название", { required: true, maxLength: 100, value: list.title });
  const [dl, desc] = field("Описание", { rows: 3, maxLength: 1000, value: list.description }, "textarea");
  const infoForm = el("form", {}, tl, dl, el("button", { type: "submit", textContent: "Сохранить" }));
  onSubmit(infoForm, async () => {
    await run(db.from("wishlists").update({ title: title.value.trim(), description: desc.value.trim() }).eq("id", id));
    toast("Сохранено ✅");
  });

  // подарки
  let editing = null;
  const [ul, url] = field("Ссылка на товар", { inputMode: "url", placeholder: "https://…" });
  const [nl, name] = field("Название", { required: true, maxLength: 200 });
  const [pl, price] = field("Цена (необязательно)", { maxLength: 50, placeholder: "2 500 ₽" });
  const [ml, note] = field("Комментарий: размер, цвет…", { maxLength: 500 });
  const [fl, file] = field("Фото с устройства (до 5 МБ)", { type: "file", accept: "image/jpeg,image/png,image/webp,image/gif" });
  const [il, image] = field("…или ссылка на картинку", { inputMode: "url" });
  // картинка из буфера обмена (на телефоне: «Скопировать изображение» → «Вставить картинку»)
  let pasted = null;
  const paste = el("button", { type: "button", className: "ghost", textContent: "Вставить картинку 📋" });
  const preview = el("img", { className: "preview", alt: "Выбранная картинка", hidden: true });
  const showPreview = (blob) => {
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.src = URL.createObjectURL(blob);
    preview.hidden = false;
  };
  paste.onclick = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith("image/"));
        if (!type) continue;
        pasted = await item.getType(type);
        file.value = "";
        image.value = "";
        return showPreview(pasted);
      }
      toast("В буфере нет картинки. Сначала скопируйте её 🖼️");
    } catch {
      toast("Не получилось вставить. Сделайте скриншот и выберите его в «Фото с устройства»");
    }
  };
  file.onchange = () => { pasted = null; if (file.files[0]) showPreview(file.files[0]); };
  const submit = el("button", { type: "submit", textContent: "Добавить подарок 🎁" });
  const cancel = el("button", { type: "button", className: "ghost", textContent: "Отменить изменения", hidden: true, onclick: reload });
  // автозагрузка по ссылке: заполняет только пустые поля
  const fill = el("button", { type: "button", className: "ghost", textContent: "Заполнить по ссылке ✨" });
  fill.onclick = async () => {
    const link = safeUrl(url.value);
    if (!link) return toast("Сначала вставьте ссылку 🔗");
    fill.disabled = true;
    fill.textContent = "Ищу… ⏳";
    const { data, error } = await db.functions.invoke("preview", { body: { url: link } });
    fill.disabled = false;
    fill.textContent = "Заполнить по ссылке ✨";
    if (error) return toast("Автозагрузка недоступна: проверьте функцию preview в Supabase");
    if (safeUrl(url.value) !== link) return; // пока искали, ссылку поменяли
    if (!name.value) name.value = data.title;
    if (!price.value) price.value = data.price;
    if (!image.value) image.value = data.image;
    toast(data.title && data.image ? "Заполнено, проверьте поля ✅" : "Этот сайт не отдал все данные, допишите вручную ✍️");
  };
  url.addEventListener("paste", () => setTimeout(() => { if (!name.value) fill.click(); }));
  const giftForm = el("form", {}, ul, fill, nl, pl, ml, fl, paste, preview, il, submit, cancel);
  onSubmit(giftForm, async () => {
    let imageUrl = safeUrl(image.value);
    const photo = pasted || file.files[0];
    if (photo) {
      imageUrl = await uploadPhoto(photo, userId);
      if (imageUrl === null) return;
    }
    const row = { wishlist_id: id, title: name.value.trim(), url: safeUrl(url.value), image_url: imageUrl, price: price.value.trim(), note: note.value.trim() };
    await run(editing ? db.from("gifts").update(row).eq("id", editing) : db.from("gifts").insert(row));
    toast("Готово ✨");
    await reload();
  });

  const cards = gifts.map((g, i) => {
    const edit = el("button", { textContent: "✏️", title: "Изменить" });
    edit.onclick = () => {
      editing = g.id;
      url.value = g.url; name.value = g.title; price.value = g.price; note.value = g.note; image.value = g.image_url;
      submit.textContent = "Сохранить подарок";
      cancel.hidden = false;
      giftForm.scrollIntoView({ behavior: "smooth" });
    };
    const del = el("button", { className: "ghost", textContent: "🗑️", title: "Удалить" });
    del.onclick = async () => {
      if (!confirm(`Удалить «${g.title}»?`)) return;
      await run(db.from("gifts").delete().eq("id", g.id));
      await reload();
    };
    return giftCard(g, i, edit, del);
  });

  // пункты выдачи
  const [kl, market] = field("Где", {}, "select");
  market.append(...["Ozon", "Wildberries", "Яндекс Маркет", "Другое"].map((m) => el("option", { textContent: m })));
  const [al, address] = field("Адрес ПВЗ", { required: true, maxLength: 300 });
  let editingPoint = null;
  const pointSubmit = el("button", { type: "submit", textContent: "Добавить адрес 📍" });
  const pointCancel = el("button", { type: "button", className: "ghost", textContent: "Отменить изменения", hidden: true, onclick: reload });
  const pointForm = el("form", {}, kl, al, pointSubmit, pointCancel);
  onSubmit(pointForm, async () => {
    const row = { wishlist_id: id, market: market.value, address: address.value.trim() };
    await run(editingPoint ? db.from("pickup_points").update(row).eq("id", editingPoint) : db.from("pickup_points").insert(row));
    toast("Готово ✨");
    await reload();
  });
  const pointList = el("ul", { className: "list" }, ...points.map((p) => {
    const edit = el("button", { textContent: "✏️", title: "Изменить" });
    edit.onclick = () => {
      editingPoint = p.id;
      market.value = p.market; address.value = p.address;
      pointSubmit.textContent = "Сохранить адрес";
      pointCancel.hidden = false;
      pointForm.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    const del = el("button", { className: "ghost", textContent: "🗑️", title: "Удалить" });
    del.onclick = async () => {
      if (!confirm("Удалить этот адрес?")) return;
      await run(db.from("pickup_points").delete().eq("id", p.id));
      await reload();
    };
    return el("li", {}, el("span", { textContent: `${p.market}: ${p.address}` }), el("div", { className: "row nowrap" }, edit, del));
  }));

  // аватарка вишлиста
  const avatarInput = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp,image/gif", className: "file-hidden" });
  const setAvatar = async (url) => {
    await run(db.from("wishlists").update({ avatar_url: url }).eq("id", id));
    // старую картинку убираем из хранилища, чтобы не занимала место
    const oldPath = (list.avatar_url || "").split("/object/public/photos/")[1];
    if (oldPath) await db.storage.from("photos").remove([oldPath]);
    await reload();
  };
  avatarInput.onchange = async () => {
    const photo = avatarInput.files[0];
    if (!photo) return;
    const url = await uploadPhoto(photo, userId);
    if (url) await setAvatar(url);
    avatarInput.value = "";
  };
  const avatarBlock = el("div", { className: "row" },
    avatar(list.avatar_url),
    el("label", { className: "btn ghost file" }, list.avatar_url ? "Сменить картинку 🖼️" : "Поставить картинку 🖼️", avatarInput),
    list.avatar_url && el("button", { className: "ghost", textContent: "Убрать", onclick: () => setAvatar("") }));

  show(
    el("p", {}, el("a", { href: "./", textContent: "← Мои вишлисты" })),
    avatarBlock,
    el("h1", { textContent: list.title }),
    el("div", { className: "row" }, share, removeList),
    el("h2", { textContent: "Подарки" }),
    el("div", { className: "panel" }, giftForm),
    el("div", { className: "grid" }, ...cards),
    el("h2", { textContent: "Пункты выдачи" }),
    el("p", { className: "muted", textContent: "Друзья увидят адреса после того, как забронируют подарок." }),
    pointList,
    el("div", { className: "panel" }, pointForm),
    el("h2", { textContent: "О вишлисте" }),
    el("div", { className: "panel" }, infoForm));
}

// ---------- страница для друзей ----------
async function publicPage(id) {
  const token = guestToken();
  const list = await run(db.rpc("get_wishlist", { p_id: id, p_token: token }));
  if (!list) return show(el("p", { className: "center", textContent: "Вишлист не найден 🙈" }));

  const cards = list.gifts.map((g, i) => {
    let action = null;
    if (!list.is_owner && !g.booked) {
      action = el("button", { textContent: "Забронировать 💝" });
      action.onclick = async () => {
        action.disabled = true;
        const ok = await run(db.rpc("book_gift", { p_gift: g.id, p_token: token }));
        if (ok) { confetti(); toast("Забронировано! Друг об этом не узнает 🤫"); }
        else toast("Этот подарок только что заняли 🥲");
        await publicPage(id);
      };
    } else if (g.mine) {
      action = el("button", { textContent: "Отменить бронь" });
      action.onclick = async () => {
        action.disabled = true;
        await run(db.rpc("cancel_booking", { p_gift: g.id, p_token: token }));
        await publicPage(id);
      };
    }
    return giftCard(g, i, action);
  });

  show(
    list.avatar_url && avatar(list.avatar_url),
    el("h1", { textContent: list.title }),
    list.description && el("p", { className: "muted text", textContent: list.description }),
    list.is_owner && el("p", { className: "panel", textContent: "Это ваш вишлист: брони здесь от вас скрыты, чтобы не испортить сюрприз 🤫" }),
    el("div", { className: "grid" }, ...cards),
    !cards.length && el("p", { className: "muted center", textContent: "Здесь пока нет подарков." }),
    list.has_points && el("h2", { textContent: "📍 Пункты выдачи" }),
    list.has_points && (list.points.length
      ? el("div", {},
          el("ul", { className: "list" }, ...list.points.map((p) => el("li", { textContent: `${p.market}: ${p.address}` }))),
          el("p", { className: "muted", textContent: "Если оформляете доставку в этот ПВЗ, не забудьте переслать имениннику код получения." }))
      : el("p", { className: "muted", textContent: "Адреса появятся после бронирования подарка." })));
}

// ---------- запуск ----------
async function start() {
  const { data: { session } } = await db.auth.getSession();
  const logout = document.getElementById("logout");
  logout.hidden = !session;
  logout.onclick = async () => { await db.auth.signOut(); location.href = "./"; };

  if (params.get("id")) return publicPage(params.get("id"));
  if (!session) return authPage();
  if (params.get("edit")) return editPage(params.get("edit"), session.user.id);
  return homePage();
}
start().catch((e) => {
  console.error(e);
  show(el("p", { className: "center", textContent: "Не получилось загрузить. Проверьте ссылку и соединение с интернетом." }));
});
