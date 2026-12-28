import { createExpenseHandler } from './_lib/expense-handler.js';
import { supabaseRpc } from './_lib/expense-store.js';

export default createExpenseHandler(supabaseRpc);
