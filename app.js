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
    const selectedLedger = $("ledgerParty").value;
    $("ledgerParty").innerHTML = '<option value="">Party चुनें</option>' + partiesCache.map(p => '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>').join("");
    if (partiesCache.some(p => p.id === selectedLedger)) $("ledgerParty").value = selectedLedger;
    $("transactionType").dispatchEvent(new Event("change"));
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
    let result = await client.from("products")
      .select("id,name,sku,unit,purchase_rate,sale_rate,opening_stock,current_stock,gst_percent")
      .eq("owner_id", currentUser.id).order("name", { ascending: true });
    if (result.error && String(result.error.message || "").includes("current_stock")) {
      result = await client.from("products")
        .select("id,name,sku,unit,purchase_rate,sale_rate,opening_stock,gst_percent")
        .eq("owner_id", currentUser.id).order("name", { ascending: true });
    }
    if (result.error) throw result.error;
    productsCache = result.data || [];
    renderProducts();
  }
  function renderProducts() {
    const q = $("productSearch").value.trim().toLowerCase();
    const rows = productsCache.filter(p => [p.name,p.sku,p.unit].some(v => String(v || "").toLowerCase().includes(q)));
    $("productRows").innerHTML = rows.length ? rows.map(p => `<tr>
      <td><strong>${escapeHtml(p.name)}</strong><small class="cell-sub">${Number(p.gst_percent || 0)}% GST</small></td>
      <td>${escapeHtml(p.sku || "—")}</td><td>${money(p.sale_rate)}</td>
      <td>${Number(p.current_stock ?? p.opening_stock ?? 0).toLocaleString("en-IN")} ${escapeHtml(p.unit || "")}</td>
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
      .select("id,invoice_no,invoice_type,invoice_date,total_amount,status,parties(name)")
      .eq("owner_id", currentUser.id)
      .in("status", ["draft","posted"])
      .order("created_at", { ascending: false }).limit(50);
    if (error) throw error;
    $("invoiceRows").innerHTML = data?.length ? data.map(row => `<tr>
      <td><strong>${escapeHtml(row.invoice_no)}</strong></td><td>${row.invoice_type === "sale" ? "Sales" : "Purchase"}</td>
      <td>${escapeHtml(row.invoice_date)}</td><td>${escapeHtml(row.parties?.name || "—")}</td>
      <td>${money(row.total_amount)}</td><td>${row.status === "draft" ? "Draft" : "Posted"}</td>
      <td>${row.status === "draft" ? `<button class="table-action" data-post-invoice="${row.id}">Post</button>` : `<button class="table-action" data-print-invoice="${row.id}">Print</button>`}</td></tr>`).join("") : '<tr><td colspan="7">अभी कोई Invoice नहीं है।</td></tr>';
  }
  async function postInvoice(id, button) {
    if (!confirm("इस Draft को Post करें? Posting के बाद Sales/Purchase totals और stock balance अपडेट होंगे।")) return;
    button.disabled = true;
    button.textContent = "Posting…";
    const { data, error } = await client.rpc("post_om_invoice", { p_invoice_id: id });
    if (error) {
      button.disabled = false;
      button.textContent = "Post";
      alert("Invoice Post नहीं हुआ: " + error.message);
      return;
    }
    await Promise.all([loadDashboard(), loadProducts(), loadDraftInvoices(), loadTransactions()]);
    alert("Invoice " + (data?.invoice_no || "") + " सफलतापूर्वक Posted हो गया। Stock भी अपडेट हो गया है।");
  }
  async function printInvoice(id) {
    const win = window.open("", "_blank");
    if (!win) { alert("Print window blocked. कृपया इस साइट के लिए pop-ups allow करें।"); return; }
    const { data: inv, error } = await client.from("invoices")
      .select("*,parties(name,address,gstin,phone),invoice_items(quantity,rate,gst_percent,amount,description,products(name,hsn_code,unit))")
      .eq("id", id).eq("owner_id", currentUser.id).eq("status", "posted").single();
    if (error) { win.close(); alert("Invoice load नहीं हुआ: " + error.message); return; }
    const { data: biz } = await client.from("businesses")
      .select("business_name,address,phone,gstin").eq("owner_id", currentUser.id).maybeSingle();
    const party = inv.parties || {};
    const rows = (inv.invoice_items || []).map((item, i) => {
      const taxable = Number(item.amount || 0);
      const tax = Math.round(taxable * Number(item.gst_percent || 0)) / 100;
      return `<tr><td>${i+1}</td><td>${escapeHtml(item.description || item.products?.name || "")}</td><td>${escapeHtml(item.products?.hsn_code || "—")}</td><td>${Number(item.quantity).toLocaleString("en-IN")} ${escapeHtml(item.products?.unit || "")}</td><td>₹${Number(item.rate).toFixed(2)}</td><td>${Number(item.gst_percent).toFixed(2)}%</td><td>₹${taxable.toFixed(2)}</td><td>₹${tax.toFixed(2)}</td><td>₹${(taxable+tax).toFixed(2)}</td></tr>`;
    }).join("");
    const title = inv.invoice_type === "sale" ? "TAX INVOICE" : "PURCHASE BILL";
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title} ${escapeHtml(inv.invoice_no)}</title><style>
      body{font:14px Arial,sans-serif;color:#172033;margin:28px}h1,h2,p{margin:5px 0}.head{display:flex;justify-content:space-between;border-bottom:2px solid #222;padding-bottom:14px}.meta{display:flex;justify-content:space-between;margin:20px 0}.box{width:48%}table{width:100%;border-collapse:collapse;margin-top:18px}th,td{border:1px solid #999;padding:8px;text-align:left;font-size:12px}th{background:#f0f2f6}.totals{margin:18px 0 0 auto;width:280px}.totals div{display:flex;justify-content:space-between;padding:5px;border-bottom:1px solid #ddd}.sign{margin-top:65px;display:flex;justify-content:space-between}@media print{button{display:none}body{margin:12mm}}</style></head><body>
      <div class="head"><div><h1>${escapeHtml(biz?.business_name || "OM TRADERS")}</h1><p>${escapeHtml(biz?.address || "")}</p><p>Phone: ${escapeHtml(biz?.phone || "—")} | GSTIN: ${escapeHtml(biz?.gstin || "—")}</p></div><div><h2>${title}</h2><p><b>No:</b> ${escapeHtml(inv.invoice_no)}</p><p><b>Date:</b> ${escapeHtml(inv.invoice_date)}</p><p><b>Status:</b> POSTED</p></div></div>
      <div class="meta"><div class="box"><b>${inv.invoice_type === "sale" ? "Bill To" : "Supplier"}</b><h3>${escapeHtml(party.name || "")}</h3><p>${escapeHtml(party.address || "")}</p><p>GSTIN: ${escapeHtml(party.gstin || "—")}</p><p>Phone: ${escapeHtml(party.phone || "—")}</p></div></div>
      <table><thead><tr><th>#</th><th>Product</th><th>HSN</th><th>Qty</th><th>Rate</th><th>GST</th><th>Taxable</th><th>GST Amt</th><th>Line Total</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="totals"><div><span>Taxable Amount</span><b>₹${Number(inv.subtotal).toFixed(2)}</b></div><div><span>GST Amount</span><b>₹${Number(inv.tax_amount).toFixed(2)}</b></div><div><span>Discount</span><b>₹${Number(inv.discount).toFixed(2)}</b></div><div><span>Grand Total</span><b>₹${Number(inv.total_amount).toFixed(2)}</b></div></div>
      <div class="sign"><span>Customer Signature</span><span>For ${escapeHtml(biz?.business_name || "OM TRADERS")}<br><br>Authorized Signatory</span></div><script>window.onload=()=>window.print();<\/script></body></html>`);
    win.document.close();
  }

  async function loadTransactions() {
    const [tx, inv] = await Promise.all([
      client.from("transactions").select("id,party_id,transaction_type,transaction_date,amount,payment_mode,reference_no,parties(name)")
        .eq("owner_id",currentUser.id).order("transaction_date",{ascending:false}).limit(100),
      client.from("invoices").select("party_id,invoice_type,total_amount").eq("owner_id",currentUser.id).eq("status","posted")
    ]);
    if(tx.error) throw tx.error; if(inv.error) throw inv.error;
    const map=new Map();
    for(const p of partiesCache) map.set(p.id,{name:p.name,sales:0,purchases:0,receipts:0,payments:0});
    for(const i of inv.data||[]){const b=map.get(i.party_id)||{name:"",sales:0,purchases:0,receipts:0,payments:0};b[i.invoice_type==="sale"?"sales":"purchases"]+=Number(i.total_amount||0);map.set(i.party_id,b);}
    for(const t of tx.data||[]){const b=map.get(t.party_id)||{name:t.parties?.name||"",sales:0,purchases:0,receipts:0,payments:0};b[t.transaction_type==="receipt"?"receipts":"payments"]+=Number(t.amount||0);map.set(t.party_id,b);}
    $("outstandingRows").innerHTML=[...map.values()].map(b=>{const due=b.sales-b.receipts,pay=b.purchases-b.payments;return `<tr><td><strong>${escapeHtml(b.name)}</strong></td><td>${money(due)}</td><td>${money(pay)}</td><td><strong>${money(due-pay)}</strong></td></tr>`;}).join("")||'<tr><td colspan="4">कोई रिकॉर्ड नहीं।</td></tr>';
    $("transactionRows").innerHTML=(tx.data||[]).map(t=>`<tr><td>${escapeHtml(t.transaction_date)}</td><td>${t.transaction_type==="receipt"?"Receipt":"Payment"}</td><td>${escapeHtml(t.parties?.name||"—")}</td><td>${money(t.amount)}</td><td>${escapeHtml(t.payment_mode||"—")}</td><td>${escapeHtml(t.reference_no||"—")}</td></tr>`).join("")||'<tr><td colspan="6">अभी कोई Payment / Receipt नहीं है।</td></tr>';
  }


  async function loadPartyLedger() {
    const partyId=$("ledgerParty").value;
    if(!partyId){$("ledgerRows").innerHTML='<tr><td colspan="6">Ledger देखने के लिए Party चुनें।</td></tr>';$("ledgerOpening").textContent=money(0);$("ledgerClosing").textContent=money(0);return;}
    const party=partiesCache.find(p=>p.id===partyId);
    const [invoices,tx]=await Promise.all([
      client.from("invoices").select("id,invoice_no,invoice_type,invoice_date,total_amount,status").eq("owner_id",currentUser.id).eq("party_id",partyId).eq("status","posted"),
      client.from("transactions").select("transaction_date,transaction_type,amount,payment_mode,reference_no,notes").eq("owner_id",currentUser.id).eq("party_id",partyId)
    ]);
    if(invoices.error)throw invoices.error;if(tx.error)throw tx.error;
    const opening=Number(party?.opening_balance||0);
    const openingDebit=party?.party_type!=="supplier";
    const entries=[];
    for(const i of invoices.data||[]) entries.push({date:i.invoice_date,ref:i.invoice_no,type:i.invoice_type==="sale"?"Sales Invoice":"Purchase Bill",debit:i.invoice_type==="sale"?Number(i.total_amount):0,credit:i.invoice_type==="purchase"?Number(i.total_amount):0,sort:0});
    for(const t of tx.data||[]) entries.push({date:t.transaction_date,ref:t.reference_no||t.payment_mode||"—",type:t.transaction_type==="receipt"?"Receipt":"Payment",debit:t.transaction_type==="payment"?Number(t.amount):0,credit:t.transaction_type==="receipt"?Number(t.amount):0,sort:1});
    entries.sort((x,y)=>x.date.localeCompare(y.date)||x.sort-y.sort);
    let balance=openingDebit?opening:-opening;
    const openingText=opening===0?money(0):((openingDebit?"Dr ":"Cr ")+money(opening));
    let rows=entries.map(e=>{balance+=e.debit-e.credit;return {date:e.date,ref:e.ref,type:e.type,debit:e.debit,credit:e.credit,balance};});
    $("ledgerOpening").textContent=openingText;
    $("ledgerClosing").textContent=(balance>=0?"Dr ":"Cr ")+money(Math.abs(balance));
    $("ledgerRows").innerHTML=rows.length?rows.map(e=>`<tr><td>${escapeHtml(e.date)}</td><td>${escapeHtml(e.ref)}</td><td>${escapeHtml(e.type)}</td><td>${e.debit?money(e.debit):"—"}</td><td>${e.credit?money(e.credit):"—"}</td><td><strong>${e.balance>=0?"Dr ":"Cr "}${money(Math.abs(e.balance))}</strong></td></tr>`).join(""):'<tr><td colspan="6">इस Party के कोई Posted Invoice या Payment/Receipt नहीं हैं।</td></tr>';
    window.omLedgerExport=()=>{const lines=[["Date","Reference","Particulars","Debit INR","Credit INR","Balance"],["","Opening Balance",openingDebit?"Debit":"Credit",openingDebit?opening:0,openingDebit?0:opening,opening]];for(const e of rows)lines.push([e.date,e.ref,e.type,e.debit,e.credit,e.balance]);const csv=lines.map(row=>row.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="OMT-Ledger-"+(party?.name||"Party").replace(/[^a-z0-9-]/gi,"_")+".csv";link.click();URL.revokeObjectURL(url);};
  }

  async function refreshMasters() {
    await Promise.all([loadParties(), loadProducts(), loadDashboard()]);
    await loadInvoiceOptions();
    await loadDraftInvoices();
    await loadTransactions();
    await loadPartyLedger();
  }
  function invoiceAmounts() {
    const qty = Number($("invoiceQty").value || 0), rate = Number($("invoiceRate").value || 0);
    const gst = Number($("invoiceGst").value || 0), discount = Number($("invoiceDiscount").value || 0);
    const subtotal = Math.round(Math.max(0, qty * rate) * 100) / 100;
    const tax = Math.round(subtotal * gst) / 100;
    const total = Math.round(Math.max(0, subtotal + tax - discount) * 100) / 100;
    $("invoiceSubtotal").textContent = money(subtotal);
    $("invoiceTax").textContent = money(tax);
    $("invoiceGrandTotal").textContent = money(total);
    return { qty, rate, gst, discount, subtotal, tax, total };
  }

  async function start() {
    const now = new Date();
    $("invoiceDate").value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("transactionDate").value = $("invoiceDate").value;
    if (!hasConfig) return showLogin("Supabase publishable/anon key अभी config.js में जोड़नी बाकी है।");
    if (!window.supabase?.createClient) return showLogin("Supabase library load नहीं हुई। Internet connection जाँचें और refresh करें।");
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data, error } = await client.auth.getSession();
    if (error) return showLogin(error.message);
    if (data.session?.user) {
      currentUser = data.session.user;
      showApp();
      try { await Promise.all([loadDashboard(), loadParties(), loadProducts()]); await loadInvoiceOptions(); await loadDraftInvoices(); await loadTransactions(); await loadPartyLedger(); }
      catch (e) { setMessage("businessMessage", e.message || "डेटा लोड नहीं हुआ।", true); }
    } else showLogin();
    client.auth.onAuthStateChange((_event, session) => {
      currentUser = session?.user || null;
      if (!currentUser) showLogin();
      else {
        showApp();
        setTimeout(() => Promise.all([loadDashboard(),loadParties(),loadProducts()]).then(async () => { await loadInvoiceOptions(); await loadDraftInvoices(); await loadTransactions(); await loadPartyLedger(); }).catch(e =>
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

  $("invoiceRows").addEventListener("click", async event => {
    const postButton = event.target.closest("[data-post-invoice]");
    const printButton = event.target.closest("[data-print-invoice]");
    if (postButton) await postInvoice(postButton.dataset.postInvoice, postButton);
    if (printButton) await printInvoice(printButton.dataset.printInvoice);
  });

  $("transactionType").addEventListener("change",()=>{const t=$("transactionType").value;const ps=partiesCache.filter(p=>t==="receipt"?["customer","both"].includes(p.party_type):["supplier","both"].includes(p.party_type));$("transactionParty").innerHTML='<option value="">Party चुनें</option>'+ps.map(p=>`<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");});
  $("transactionForm").addEventListener("submit",async e=>{e.preventDefault();const amount=Number($("transactionAmount").value||0),party=$("transactionParty").value;if(!party||amount<=0)return setMessage("transactionMessage","Party चुनें और राशि 0 से अधिक रखें।",true);const payload={owner_id:currentUser.id,party_id:party,transaction_type:$("transactionType").value,transaction_date:$("transactionDate").value,amount,payment_mode:$("paymentMode").value,reference_no:$("transactionReference").value.trim()||null,notes:$("transactionNotes").value.trim()||null};setMessage("transactionMessage","सेव हो रहा है…");const {error}=await client.from("transactions").insert(payload);if(error)return setMessage("transactionMessage",error.message,true);$("transactionForm").reset();$("transactionDate").value=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);$("transactionType").dispatchEvent(new Event("change"));setMessage("transactionMessage","Payment / Receipt सेव हो गया।");await loadTransactions();});

  $("ledgerParty").addEventListener("change",()=>loadPartyLedger().catch(e=>setMessage("ledgerMessage",e.message,true)));
  $("ledgerExport").addEventListener("click",()=>{if(window.omLedgerExport)window.omLedgerExport();});
  $("ledgerPrint").addEventListener("click",()=>window.print());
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