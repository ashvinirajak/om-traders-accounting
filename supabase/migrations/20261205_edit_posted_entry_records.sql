-- Atomic edit RPCs for posted Receipt/Payment and standalone accounting vouchers.
create or replace function public.update_om_transaction(p_transaction_id uuid,p_owner_id uuid,p_party_id uuid,p_transaction_type text,p_transaction_date date,p_amount numeric,p_payment_mode text,p_reference_no text,p_notes text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_tx public.transactions%rowtype; v_inv public.invoices%rowtype; v_entry uuid; v_party uuid; v_cash uuid;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into v_tx from public.transactions where id=p_transaction_id and owner_id=p_owner_id for update;
 if not found then raise exception 'Transaction not found or access denied'; end if;
 if not public.has_business_permission(p_owner_id,case when v_tx.transaction_type='receipt' then 'sales' else 'purchase' end)
 or not public.has_business_permission(p_owner_id,case when p_transaction_type='receipt' then 'sales' else 'purchase' end) then raise exception 'You do not have permission to edit this transaction'; end if;
 if p_transaction_type not in ('receipt','payment') or p_transaction_date is null or p_amount is null or p_amount<=0 or p_party_id is null then raise exception 'Valid type, party, date and positive amount are required'; end if;
 if not exists(select 1 from public.parties p where p.id=p_party_id and p.owner_id=p_owner_id and ((p_transaction_type='receipt' and p.party_type in ('customer','both')) or (p_transaction_type='payment' and p.party_type in ('supplier','both')))) then raise exception 'Party does not match this transaction type'; end if;
 if v_tx.invoice_id is not null then
  select * into v_inv from public.invoices where id=v_tx.invoice_id and owner_id=p_owner_id and status='posted';
  if not found then raise exception 'Linked invoice is not available'; end if;
  if v_inv.party_id is distinct from p_party_id or (v_inv.invoice_type='sale' and p_transaction_type<>'receipt') or (v_inv.invoice_type='purchase' and p_transaction_type<>'payment') then raise exception 'Linked invoice party and transaction type cannot be changed'; end if;
  if (select coalesce(sum(t.amount),0) from public.transactions t where t.invoice_id=v_tx.invoice_id and t.id<>p_transaction_id)
      + round(p_amount,2) > coalesce(v_inv.total_amount,0) + 0.01 then
   raise exception 'Edited payment exceeds the linked invoice balance'; end if;
 end if;
 update public.transactions set party_id=p_party_id,transaction_type=p_transaction_type,transaction_date=p_transaction_date,amount=round(p_amount,2),payment_mode=coalesce(nullif(trim(p_payment_mode),''),'cash'),reference_no=nullif(trim(coalesce(p_reference_no,'')),''),notes=nullif(trim(coalesce(p_notes,'')),'') where id=p_transaction_id and owner_id=p_owner_id;
 select id into v_entry from public.journal_entries where owner_id=p_owner_id and source_type='transaction' and source_id=p_transaction_id for update;
 if p_transaction_type='receipt' then select id into v_party from public.accounts where owner_id=p_owner_id and account_code='1100'; else select id into v_party from public.accounts where owner_id=p_owner_id and account_code='2000'; end if;
 if lower(coalesce(p_payment_mode,'cash')) in ('upi','bank transfer','cheque') then select id into v_cash from public.accounts where owner_id=p_owner_id and account_code='1010'; else select id into v_cash from public.accounts where owner_id=p_owner_id and account_code='1000'; end if;
 if v_party is null or v_cash is null then raise exception 'Required Party/Cash/Bank ledger is missing'; end if;
 if v_entry is not null then
  update public.journal_entries set entry_date=p_transaction_date,narration=initcap(p_transaction_type)||' - '||coalesce(nullif(trim(p_reference_no),''),'Party settlement') where id=v_entry;
  delete from public.journal_entry_lines where journal_entry_id=v_entry and owner_id=p_owner_id;
  if p_transaction_type='receipt' then insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,credit,memo) values (p_owner_id,v_entry,v_cash,round(p_amount,2),0,'Money received'),(p_owner_id,v_entry,v_party,0,round(p_amount,2),'Customer receipt');
  else insert into public.journal_entry_lines(owner_id,journal_entry_id,account_id,debit,credit,memo) values (p_owner_id,v_entry,v_party,round(p_amount,2),0,'Supplier payment'),(p_owner_id,v_entry,v_cash,0,round(p_amount,2),'Money paid'); end if;
 else perform public.write_om_transaction_journal(p_transaction_id); end if;
 return jsonb_build_object('transaction_id',p_transaction_id,'status','updated');
end; $$;
revoke all on function public.update_om_transaction(uuid,uuid,uuid,text,date,numeric,text,text,text) from public;
grant execute on function public.update_om_transaction(uuid,uuid,uuid,text,date,numeric,text,text,text) to authenticated;

create or replace function public.update_om_accounting_voucher(p_voucher_id uuid,p_owner_id uuid,p_voucher_no text,p_voucher_type text,p_voucher_date date,p_narration text,p_lines jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_v public.accounting_vouchers%rowtype; v_debit numeric(14,2); v_credit numeric(14,2); v_count integer; v_line jsonb; v_account uuid; v_d numeric(14,2); v_c numeric(14,2);
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 select * into v_v from public.accounting_vouchers where id=p_voucher_id and owner_id=p_owner_id for update;
 if not found then raise exception 'Voucher not found or access denied'; end if;
 if not public.has_business_permission(p_owner_id,'vouchers') then raise exception 'You do not have permission to edit this voucher'; end if;
 if p_voucher_type not in ('journal','contra','payment','receipt') or p_voucher_no is null or length(trim(p_voucher_no)) not between 1 and 50 or p_voucher_date is null then raise exception 'Valid voucher number, type and date are required'; end if;
 if p_lines is null or jsonb_typeof(p_lines)<>'array' then raise exception 'Voucher lines must be an array'; end if;
 select count(*),coalesce(sum(round(coalesce((x->>'debit')::numeric,0),2)),0),coalesce(sum(round(coalesce((x->>'credit')::numeric,0),2)),0) into v_count,v_debit,v_credit from jsonb_array_elements(p_lines) x;
 if v_count<2 or v_debit<=0 or abs(v_debit-v_credit)>=0.01 then raise exception 'Voucher is not balanced: debit and credit must match'; end if;
 update public.accounting_vouchers set voucher_no=trim(p_voucher_no),voucher_type=p_voucher_type,voucher_date=p_voucher_date,narration=nullif(trim(coalesce(p_narration,'')),''),total_debit=round(v_debit,2),total_credit=round(v_credit,2) where id=p_voucher_id and owner_id=p_owner_id;
 delete from public.accounting_voucher_lines where voucher_id=p_voucher_id and owner_id=p_owner_id;
 for v_line in select value from jsonb_array_elements(p_lines) loop
  v_account:=(v_line->>'account_id')::uuid; v_d:=round(coalesce((v_line->>'debit')::numeric,0),2); v_c:=round(coalesce((v_line->>'credit')::numeric,0),2);
  if v_account is null or v_d<0 or v_c<0 or (v_d>0 and v_c>0) or (v_d=0 and v_c=0) then raise exception 'Each line must have one ledger and either debit or credit'; end if;
  if not exists(select 1 from public.accounts a where a.id=v_account and a.owner_id=p_owner_id) then raise exception 'Ledger does not belong to this business'; end if;
  insert into public.accounting_voucher_lines(owner_id,voucher_id,account_id,debit,credit,memo) values(p_owner_id,p_voucher_id,v_account,v_d,v_c,nullif(trim(coalesce(v_line->>'memo','')),''));
 end loop;
 return jsonb_build_object('voucher_id',p_voucher_id,'voucher_no',trim(p_voucher_no),'voucher_type',p_voucher_type,'status','posted','total_debit',round(v_debit,2),'total_credit',round(v_credit,2));
end; $$;
revoke all on function public.update_om_accounting_voucher(uuid,uuid,text,text,date,text,jsonb) from public;
grant execute on function public.update_om_accounting_voucher(uuid,uuid,text,text,date,text,jsonb) to authenticated;
