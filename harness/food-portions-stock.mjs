import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSections, resolveSection, stockRoots, verifyStockFoods } from './food-sections.mjs';
import { portionFood } from '../src/food-portions.mjs';

const pins = {
  'defines.ltx': 'b9074e000262f3cf6a647fb7cd70e6990c1069f8be2c7fad2d749249d2af07c7',
  'items/items/items_food.ltx': '9b5aafc3032d807e60faee19a211fb9944e76de13c135cf56fe27c7531f5521d',
  'bind_item.script': '545de00e626caf4e8bb589a35c59388e62fe48ec9001c8685f8c4d20b5a35c6f',
};

async function reviewed(path,name) {
  const bytes = (await readFile(join(path,name),'latin1')).replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(bytes,'latin1').digest('hex'),pins[name],name);
  return [name,bytes];
}

export async function verifyPortionFood({ configs, scripts } = stockRoots) {
  // Reuse the reviewed stock callbacks and animation/manager data checks.
  await verifyStockFoods({configs,scripts});
  const names = ['defines.ltx','items/items/items_food.ltx'];
  const [sources] = await Promise.all([
    Promise.all(names.map(name => reviewed(configs,name))),
    reviewed(scripts,'bind_item.script'),
  ]);
  const fields = resolveSection(readSections(sources),portionFood.section);
  for (const [key,value] of Object.entries({
    class:'II_FOOD', kind:'i_food', max_uses:String(portionFood.maxUses), use_condition:'true',
    remove_after_use:'true', script_binding:'bind_item.bind', quest_item:'false', allow_repair:'false',
    use1_action_functor:'bind_item.func_separate',
  })) assert.equal(fields.get(key),value,key);
  assert.equal(fields.get('required_tool'),undefined);
  for (const [key,value] of fields) {
    if (key.startsWith('boost_') || ['eat_health','eat_radiation','eat_alcohol','wounds_heal_perc'].includes(key)) {
      assert.equal(Number(value),0,key);
    }
  }
  return {section:portionFood.section,maxUses:portionFood.maxUses,binding:fields.get('script_binding'),
    stockSplit:fields.get('use1_action_functor')};
}

if (import.meta.main) console.log(await verifyPortionFood());
