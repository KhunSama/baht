-- Baht: default global categories (context.md section 8.4).
--
-- Safe to run more than once: a row is only inserted if a global category with
-- the same type and name does not already exist.

insert into public.categories (user_id, name, name_th, type, icon, is_default)
select null, v.name, v.name_th, v.type, v.icon, true
  from (values
    -- Expenses
    ('Food & Drinks',      'อาหารและเครื่องดื่ม',     'expense', 'utensils'),
    ('Transportation',     'การเดินทาง',              'expense', 'car'),
    ('Shopping',           'ช้อปปิ้ง',                 'expense', 'shopping-bag'),
    ('Bills & Utilities',  'บิลและค่าสาธารณูปโภค',    'expense', 'receipt'),
    ('Entertainment',      'ความบันเทิง',             'expense', 'clapperboard'),
    ('Health',             'สุขภาพ',                  'expense', 'heart-pulse'),
    ('Education',          'การศึกษา',                'expense', 'graduation-cap'),
    ('Travel',             'ท่องเที่ยว',               'expense', 'plane'),
    ('Housing',            'ที่อยู่อาศัย',              'expense', 'home'),
    ('Other',              'อื่น ๆ',                   'expense', 'ellipsis'),
    -- Income
    ('Salary',             'เงินเดือน',               'income',  'briefcase'),
    ('Freelance',          'งานฟรีแลนซ์',             'income',  'laptop'),
    ('Business',           'ธุรกิจ',                  'income',  'store'),
    ('Investment Income',  'รายได้จากการลงทุน',       'income',  'trending-up'),
    ('Gift',               'ของขวัญ',                 'income',  'gift'),
    ('Other',              'อื่น ๆ',                   'income',  'ellipsis')
  ) as v (name, name_th, type, icon)
 where not exists (
   select 1
     from public.categories c
    where c.user_id is null
      and c.type = v.type
      and lower(c.name) = lower(v.name)
 );
