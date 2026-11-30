(() => {
  const $ = (id) => document.getElementById(id);
  const config = window.OM_TRADERS_CONFIG || {};
  const hasConfig = config.supabaseUrl && config.supabaseAnonKey &&
    !config.supabaseAnonKey.includes("PASTE_YOUR");
  let client = null;
  let currentUser = null;
  let partiesCache = [];
  let productsCache = [];

  const money = (value) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 2
  }).format(Number(value || 0));
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const setMessage = (id, message, error = false) => {
    $(id).textContent = message;
    $(id).classList.toggle("error", error);
  };

  function showLogin(message = "") {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("loginMessage").textContent = message;
  }
  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("userEmail").textContent = currentUser?.email || "";
  }

  async function loadDashboard() {
    const [business, sales, purchases, customers, products] = await Promise.all([
      client.from("businesses").select("business_name,address,phone,gstin").eq("owner_id", currentUser.id).maybeSingle(),
      client.from("invoices").select("total_amount").eq("owner_id", currentUser.id).eq("invoice_type", "sale").eq("status", "posted"),
      client.from("invoices").select("total_amount").eq("owner_id", currentUser.id).eq("invoice_type", "purchase").eq("status", "posted"),
      client.from("parties").select("id", { count: "exact", head: true }).eq("owner_id", currentUser.id).in("party_type", ["customer", "both"]),
      client.from("products").select("id", { count: "exact", head: true }).eq("owner_id", currentUser.id)
    ]);
    for (const result of [business, sales, purchases, customers, products]) if (result.error) throw result.error;
    const profile = business.data;
    $("businessTitle").textContent = profile?.business_name || "OM TRADERS";
    $("businessName").value = profile?.business_name || "OM TRADERS";
    $("businessPhone").value = profile?.phone || "";
    $("businessGstin").value = profile?.gstin || "";
    $("businessAddress").value = profile?.address || "";
    $("setupNotice").classList.toggle("hidden", Boolean(profile));
    $("salesTotal").textContent = money((sales.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("purchaseTotal").textContent = money((purchases.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("customerCount").textContent = customers.count || 0;
    $("productCount").textContent = products.count || 0;
    const { data: member, error: memberError } = await client.from("business_members")
      .select("role").eq("owner_id", currentUser.id).eq("user_id", currentUser.id).maybeSingle();
    if (!memberError && member?.role) $("roleTag").textContent = member.role === "admin" ? "Admin" : "Employee";
  }

  async function loadParties() {
    const { data, error } = await client.from("parties")
      .select("id,name,party_type,phone,opening_balance").eq("owner_id", currentUser.id)
      .order("name", { ascending: true });
    if (error) throw error;
    partiesCache = data || [];
    renderParties();
  }
  function renderParties() {
    const q = $("partySearch").value.trim().toLowerCase();
    const rows = partiesCache.filter(p => [p.name,p.phone,p.party_type].some(v => String(v || "").toLowerCase().includes(q)));
    $("partyRows").innerHTML = rows.length ? rows.map(p => `<tr>
      <td><strong>${escapeHtml(p.name)}</strong></td><td>${escapeHtml(p.party_type)}</td>
      <td>${escapeHtml(p.phone || "—")}</td><td>${money(p.opening_balance)}</td>
      <td><button class="table-action danger" data-delete-party="${p.id}" aria-label="Delete party">Delete</button></td></tr>`).join("")
      : '<tr><td colspan="5">कोई Party नहीं मिली।</td></tr>';
    $("partyListMessage").textContent = `${partiesCache.length} parties saved`;
  }
  async function loadProducts() {
    const { data, error } = await client.from("products")
      .select("id,name,sku,unit,purchase_rate,sale_rate,opening_stock,gst_percent")
      .eq("owner_id", currentUser.id).order("name", { ascending: true });
    if (error) throw error;
    productsCache = data || [];
    renderProducts();
  }
  function renderProducts() {
    const q = $("productSearch").value.trim().toLowerCase();
    const rows = productsCache.filter(p => [p.name,p.sku,p.unit].some(v => String(v || "").toLowerCase().includes(q)));
    $("productRows").innerHTML = rows.length ? rows.map(p => `<tr>
      <td><strong>${escapeHtml(p.name)}</strong><small class="cell-sub">${Number(p.gst_percent || 0)}% GST</small></td>
      <td>${escapeHtml(p.sku || "—")}</td><td>${money(p.sale_rate)}</td>
      <td>${Number(p.opening_stock || 0).toLocaleString("en-IN")} ${escapeHtml(p.unit || "")}</td>
      <td><button class="table-action danger" data-delete-product="${p.id}" aria-label="Delete product">Delete</button></td></tr>`).join("")
      : '<tr><td colspan="5">कोई Product नहीं मिला।</td></tr>';
  }
  async function loadInvoiceOptions() {
    const party = $("invoiceParty"), product = $("invoiceProduct");
    const type = $("invoiceType").value;
    const eligible = partiesCache.filter(p => type === "sale" ? ["customer","both"].includes(p.party_type) : ["supplier","both"].includes(p.party_type));
    party.innerHTML = '<option value="">Party चुनें</option>' + eligible.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
    product.innerHTML = '<option value="">Product चुनें</option>' + productsCache.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
  }
  async function loadDraftInvoices() {
    const { data, error } = await client.from("invoices")
      .select("invoice_no,invoice_type,invoice_date,total_amount,status,parties(name)")
      .eq("owner_id", currentUser.id).eq("status", "draft")
      .order("created_at", { ascending: false }).limit(30);
    if (error) throw error;
    $("invoiceRows").innerHTML = data?.length ? data.map(row => `<tr>
      <td><strong>${escapeHtml(row.invoice_no)}</strong></td><td>${row.invoice_type === "sale" ? "Sales" : "Purchase"}</td>
      <td>${escapeHtml(row.invoice_date)}</td><td>${escapeHtml(row.parties?.name || "—")}</td>
      <td>${money(row.total_amount)}</td><td>Draft</td></tr>`).join("") : '<tr><td colspan="6">अभी कोई Draft invoice नहीं है।</td></tr>';
  }
  async function refreshMasters() {
    await Promise.all([loadParties(), loadProducts(), loadDashboard()]);
    await loadInvoiceOptions();
    await loadDraftInvoices();
  }
  function invoiceAmounts() {
    const qty = Number($("invoiceQty").value || 0), rate = Number($("invoiceRate").value || 0);
    const gst = Number($("invoiceGst").value || 0), discount = Number($("invoiceDiscount").value || 0);
    const subtotal = Math.max(0, qty * rate);
    const tax = subtotal * gst / 100;
    const total = Math.max(0, subtotal + tax - discount);
    $("invoiceSubtotal").textContent = money(subtotal);
    $("invoiceTax").textContent = money(tax);
    $("invoiceGrandTotal").textContent = money(total);
    return { qty, rate, gst, discount, subtotal, tax, total };
  }

  async function start() {
    const now = new Date();
    $("invoiceDate").value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    if (!hasConfig) return showLogin("Supabase publishable/anon key अभी config.js में जोड़नी बाकी है।");
    if (!window.supabase?.createClient) return showLogin("Supabase library load नहीं हुई। Internet connection जाँचें और refresh करें।");
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data, error } = await client.auth.getSession();
    if (error) return showLogin(error.message);
    if (data.session?.user) {
      currentUser = data.session.user;
      showApp();
      try { await Promise.all([loadDashboard(), loadParties(), loadProducts()]); await loadInvoiceOptions(); await loadDraftInvoices(); }
      catch (e) { setMessage("businessMessage", e.message || "डेटा लोड नहीं हुआ।", true); }
    } else showLogin();
    client.auth.onAuthStateChange((_event, session) => {
      currentUser = session?.user || null;
      if (!currentUser) showLogin();
      else {
        showApp();
        setTimeout(() => Promise.all([loadDashboard(),loadParties(),loadProducts()]).then(async () => { await loadInvoiceOptions(); await loadDraftInvoices(); }).catch(e =>
          setMessage("businessMessage", e.message || "डेटा लोड नहीं हुआ।", true)), 0);
      }
    });
  }

  $("loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!hasConfig) return showLogin("पहले config.js में Supabase publishable/anon key जोड़ें।");
    setMessage("loginMessage", "Login हो रहा है…");
    const { error } = await client.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
    if (error) setMessage("loginMessage", error.message, true);
  });
  $("logoutButton").addEventListener("click", async () => { if (client) await client.auth.signOut(); });

  $("businessForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    setMessage("businessMessage", "Saving…");
    const payload = { owner_id: currentUser.id, business_name: $("businessName").value.trim(),
      phone: $("businessPhone").value.trim() || null, gstin: $("businessGstin").value.trim().toUpperCase() || null,
      address: $("businessAddress").value.trim() || null };
    const { error } = await client.from("businesses").upsert(payload, { onConflict: "owner_id" });
    if (error) return setMessage("businessMessage", error.message, true);
    setMessage("businessMessage", "Business profile saved.");
    await loadDashboard();
  });

  $("partyForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    setMessage("partyMessage", "Saving…");
    const payload = { owner_id: currentUser.id, name: $("partyName").value.trim(),
      party_type: $("partyType").value, phone: $("partyPhone").value.trim() || null,
      gstin: $("partyGstin").value.trim().toUpperCase() || null,
      address: $("partyAddress").value.trim() || null, opening_balance: Number($("partyOpening").value || 0) };
    const { error } = await client.from("parties").insert(payload);
    if (error) return setMessage("partyMessage", error.message, true);
    $("partyForm").reset(); $("partyOpening").value = "0";
    setMessage("partyMessage", "Party सफलतापूर्वक सेव हो गई।");
    try { await refreshMasters(); } catch (e) { setMessage("partyMessage", e.message, true); }
  });

  $("productForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    setMessage("productMessage", "Saving…");
    const payload = { owner_id: currentUser.id, name: $("productName").value.trim(),
      sku: $("productSku").value.trim() || null, unit: $("productUnit").value.trim() || "Pcs",
      hsn_code: $("productHsn").value.trim() || null, gst_percent: Number($("productGst").value || 0),
      purchase_rate: Number($("productPurchase").value || 0), sale_rate: Number($("productSale").value || 0),
      opening_stock: Number($("productStock").value || 0) };
    const { error } = await client.from("products").insert(payload);
    if (error) return setMessage("productMessage", error.message, true);
    $("productForm").reset(); $("productUnit").value = "Pcs"; $("productGst").value = "0";
    $("productPurchase").value = "0"; $("productSale").value = "0"; $("productStock").value = "0";
    setMessage("productMessage", "Product सफलतापूर्वक सेव हो गया।");
    try { await refreshMasters(); } catch (e) { setMessage("productMessage", e.message, true); }
  });

  $("invoiceType").addEventListener("change", loadInvoiceOptions);
  $("invoiceProduct").addEventListener("change", () => {
    const p = productsCache.find(x => x.id === $("invoiceProduct").value);
    if (!p) return;
    $("invoiceRate").value = $("invoiceType").value === "sale" ? Number(p.sale_rate || 0) : Number(p.purchase_rate || 0);
    $("invoiceGst").value = Number(p.gst_percent || 0);
    invoiceAmounts();
  });
  ["invoiceQty","invoiceRate","invoiceGst","invoiceDiscount"].forEach(id => $(id).addEventListener("input", invoiceAmounts));
  $("invoiceForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser) return;
    const values = invoiceAmounts();
    const invoiceNo = $("invoiceNumber").value.trim();
    if (!invoiceNo || !$("invoiceParty").value || !$("invoiceProduct").value || values.qty <= 0 || values.rate < 0 ||
        values.gst < 0 || values.gst > 100 || values.discount > values.subtotal + values.tax) {
      return setMessage("invoiceMessage", "कृपया सही Invoice details भरें। Discount कुल राशि से अधिक नहीं हो सकता।", true);
    }
    setMessage("invoiceMessage", "Draft सेव हो रहा है…");
    const type = $("invoiceType").value;
    const header = { owner_id: currentUser.id, invoice_no: invoiceNo, invoice_type: type,
      party_id: $("invoiceParty").value, invoice_date: $("invoiceDate").value,
      subtotal: values.subtotal, tax_amount: values.tax, discount: values.discount,
      total_amount: values.total, status: "draft", notes: "Single-line draft entry" };
    const { data: saved, error } = await client.from("invoices").insert(header).select("id").single();
    if (error) return setMessage("invoiceMessage", error.message, true);
    const selectedProduct = productsCache.find(p => p.id === $("invoiceProduct").value);
    const line = { owner_id: currentUser.id, invoice_id: saved.id, product_id: selectedProduct.id,
      description: selectedProduct.name, quantity: values.qty, rate: values.rate,
      gst_percent: values.gst, amount: values.subtotal };
    const { error: itemError } = await client.from("invoice_items").insert(line);
    if (itemError) {
      await client.from("invoices").delete().eq("id", saved.id).eq("owner_id", currentUser.id);
      return setMessage("invoiceMessage", "Invoice item सेव नहीं हुआ; Draft हटाने का प्रयास किया गया। " + itemError.message, true);
    }
    $("invoiceForm").reset();
    const today = new Date();
    $("invoiceDate").value = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("invoiceQty").value = "1"; $("invoiceRate").value = "0"; $("invoiceGst").value = "0"; $("invoiceDiscount").value = "0";
    await loadInvoiceOptions(); invoiceAmounts(); await loadDraftInvoices();
    setMessage("invoiceMessage", "Draft invoice सफलतापूर्वक सेव हो गया। अभी stock या posted sales/purchase में बदलाव नहीं हुआ है।");
  });

  $("partySearch").addEventListener("input", renderParties);
  $("productSearch").addEventListener("input", renderProducts);
  $("partyRows").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-delete-party]");
    if (!button || !confirm("इस Party को हटाएँ?")) return;
    const { error } = await client.from("parties").delete().eq("id", button.dataset.deleteParty).eq("owner_id", currentUser.id);
    if (error) return setMessage("partyListMessage", error.message, true);
    try { await refreshMasters(); } catch (e) { setMessage("partyListMessage", e.message, true); }
  });
  $("productRows").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-delete-product]");
    if (!button || !confirm("इस Product को हटाएँ?")) return;
    const { error } = await client.from("products").delete().eq("id", button.dataset.deleteProduct).eq("owner_id", currentUser.id);
    if (error) return setMessage("productMessage", error.message, true);
    try { await refreshMasters(); } catch (e) { setMessage("productMessage", e.message, true); }
  });

  start();
})();