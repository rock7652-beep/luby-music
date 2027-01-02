import { createClassSeatsHandler } from './_lib/class-seats.js';
import { supabaseRpc } from './_lib/expense-store.js';

export default createClassSeatsHandler(supabaseRpc);
