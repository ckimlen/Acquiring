/** Users, roles, items, locations, lists and settings. */

function save_(table, key, fields, isNew, action) {
  const old = Db_.get(table, key);
  if (isNew) check_(!old, table.replace(/s$/, '') + ' "' + key + '" already exists.');
  else if (!old) throw appError_('NOT_FOUND', key + ' was not found.');
  const before = old ? Object.assign({}, old) : null;
  const row = old ? Db_.update(table, old, fields) : Db_.insert(table, fields);
  audit_(action, table, key, before, row);
  return row;
}

function lookupHas_(type, code) { const l = Db_.get('Lookups', type + '|' + code); return !!l && l.Active; }
function needLookup_(type, code, label) { check_(lookupHas_(type, trim_(code)), label + ' "' + trim_(code) + '" is not in the approved list.'); return trim_(code); }

/** Shared by the item form and the import. Returns clean fields or throws a readable error. */
function cleanItem_(p) {
  need_(p, { ItemCode: 'Item code', ItemName: 'Item name', Category: 'Category', UOM: 'Unit of measure', TrackingType: 'Tracking type' });
  const code = trim_(p.ItemCode).toUpperCase();
  check_(/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(code), 'Item code may only contain letters, numbers, dot, dash and underscore (2-40 characters).');
  const tracking = enum_(p.TrackingType, 'TrackingType', 'Tracking type');
  const material = enum_(p.KHQRMaterial || 'NONE', 'KHQRMaterial', 'KHQR material');
  check_(material === 'NONE' || tracking === 'QUANTITY' || tracking === 'BATCH', 'KHQR stickers and standees must be tracked by quantity or batch.');
  const old = Db_.get('Items', code);
  check_(!old || old.TrackingType === tracking || !Db_.all('Ledger').some(l => l.ItemCode === code), 'The tracking type cannot change after stock has moved.');
  return {
    ItemCode: code, ItemName: trim_(p.ItemName), Category: needLookup_('CATEGORY', p.Category, 'Category'), UOM: needLookup_('UOM', p.UOM, 'Unit of measure'),
    TrackingType: tracking, MinLevel: p.MinLevel === '' || p.MinLevel === undefined ? 0 : qty_(p.MinLevel, 'Minimum level', true), Description: trim_(p.Description), KHQRMaterial: material, Active: p.Active !== false
  };
}

function cleanLocation_(p) {
  need_(p, { LocationCode: 'Location code', LocationName: 'Location name', Type: 'Type' });
  const code = trim_(p.LocationCode).toUpperCase();
  check_(/^[A-Z0-9][A-Z0-9._-]{1,39}$/.test(code), 'Location code may only contain letters, numbers, dot, dash and underscore (2-40 characters).');
  if (p.Active === false) check_(!Db_.all('Balances').some(b => b.LocationCode === code && (b.OnHand || b.Quarantine || b.InTransit)), 'This location still holds stock and cannot be deactivated.');
  return { LocationCode: code, LocationName: trim_(p.LocationName), Type: enum_(p.Type, 'LocationType', 'Type'), BranchCode: trim_(p.BranchCode) ? needLookup_('BRANCH', p.BranchCode, 'Branch') : '', Custodian: trim_(p.Custodian).toLowerCase(), Active: p.Active !== false };
}

function masterRoutes_() {
  return {
    'user.list': { perm: 'user.manage', fn: () => Db_.all('Users') },
    'user.save': { perm: 'user.manage', write: true, fn: (p, ctx) => {
      need_(p, { Email: 'Email', Name: 'Name', Role: 'Role', Scope: 'Data access' });
      const email = trim_(p.Email).toLowerCase();
      check_(/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email), 'Enter a valid email address.');
      Db_.must('Roles', p.Role, 'Role');
      const scope = enum_(p.Scope, 'Scope', 'Data access'), branches = csv_(p.Branches), locations = csv_(p.Locations);
      branches.forEach(b => needLookup_('BRANCH', b, 'Branch'));
      locations.forEach(l => Db_.must('Locations', l, 'Location'));
      check_(scope !== 'BRANCH' || branches.length, 'Choose at least one branch for branch-level access.');
      if (email === ctx.email) check_(p.Active !== false && p.Role === ctx.role, 'You cannot deactivate yourself or change your own role.');
      save_('Users', email, { Email: email, Name: trim_(p.Name), Role: p.Role, Scope: scope, Branches: branches.join(','), Locations: locations.join(','), Active: p.Active !== false }, p._new, 'user.save');
    } },
    'role.list': { perm: 'user.manage', fn: () => ({ roles: Db_.all('Roles'), permissions: PERMISSIONS_ }) },
    'role.save': { perm: 'user.manage', write: true, fn: p => {
      const perms = csv_(p.Permissions);
      perms.forEach(x => check_(PERMISSIONS_[x], 'Unknown permission ' + x));
      check_(p.Role !== 'ADMIN' || perms.indexOf('user.manage') >= 0, 'The administrator role must keep user management.');
      save_('Roles', p.Role, { Role: p.Role, Permissions: perms.join(',') }, false, 'role.save');
    } },
    'item.list': { fn: () => Db_.all('Items') },
    'item.save': { perm: 'master.manage', write: true, fn: p => {
      const f = cleanItem_(p);
      if (!f.Active) check_(!Db_.all('Balances').some(b => b.ItemCode === f.ItemCode && (b.OnHand || b.InTransit || b.Quarantine)), 'This item still has stock and cannot be deactivated.');
      save_('Items', f.ItemCode, f, p._new, 'item.save');
    } },
    'location.list': { perm: 'master.manage', fn: () => Db_.all('Locations') },
    'location.save': { perm: 'master.manage', write: true, fn: p => { const f = cleanLocation_(p); save_('Locations', f.LocationCode, f, p._new, 'location.save'); } },
    'lookup.list': { perm: 'master.manage', fn: () => Db_.all('Lookups') },
    'lookup.save': { perm: 'master.manage', write: true, fn: p => {
      need_(p, { Type: 'List', Code: 'Code' });
      check_(DEFAULT_LOOKUPS_[p.Type], 'Unknown list.');
      const code = trim_(p.Code);
      check_(code.indexOf('|') < 0 && code.indexOf(',') < 0, 'Codes cannot contain | or a comma.');
      save_('Lookups', p.Type + '|' + code, { LookupID: p.Type + '|' + code, Type: p.Type, Code: code, Name: trim_(p.Name) || code, Active: p.Active !== false }, p._new, 'lookup.save');
    } },
    'setting.list': { perm: 'settings.manage', fn: () => ({
      settings: Object.keys(DEFAULT_SETTINGS_).map(k => ({ key: k, label: DEFAULT_SETTINGS_[k][1], type: DEFAULT_SETTINGS_[k][2], value: setting_(k) })),
      database: isOwner_() ? 'https://docs.google.com/spreadsheets/d/' + Db_.id() : ''
    }) },
    'setting.save': { perm: 'settings.manage', write: true, fn: p => {
      Object.keys(p.values || {}).forEach(k => {
        const def = DEFAULT_SETTINGS_[k];
        check_(def, 'Unknown setting ' + k);
        const v = def[2] === 'bool' ? String(p.values[k] === true) : def[2] === 'number' ? String(qty_(p.values[k], def[1])) : trim_(p.values[k]);
        if (k === 'UAT_MODE' && v === 'true' && !isOwner_()) throw appError_('DENIED', 'Only the script owner can turn on UAT mode.');
        if (k === 'WORKING_DAYS') check_(v && csv_(v).every(d => /^[1-7]$/.test(d)), 'Working days must be numbers from 1 (Monday) to 7 (Sunday), separated by commas.');
        if (k === 'HOLIDAYS') csv_(v).forEach(d => date_(d, 'Holiday ' + d, true));
        const row = Db_.get('Settings', k), before = row ? row.Value : String(def[0]);
        if (before === v) return;
        if (row) Db_.update('Settings', row, { Value: v }); else Db_.insert('Settings', { Key: k, Value: v });
        audit_('setting.save', 'Settings', k, { value: before }, { value: v });
      });
      check_(setting_('LONG_INACTIVE_MONTHS') > setting_('INACTIVE_MONTHS'), 'The long-term inactive period must be longer than the first inactive period.');
      ['PILOT_SUCCESS_PCT', 'ROLLOUT_SUCCESS_PCT'].forEach(k => check_(setting_(k) <= 100, DEFAULT_SETTINGS_[k][1] + ' cannot be more than 100.'));
    } }
  };
}
