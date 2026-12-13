import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const supabase = createClient(supabaseUrl, supabaseAnonKey);

export interface EyewearFrame {
  id: string;
  created_at: string;
  user_id: string | null;
  model_number: string;
  brand: string | null;
  color_code: string | null;
  color_name: string | null;
  lens_width: number | null;
  bridge_width: number | null;
  temple_length: number | null;
  material: string | null;
  wholesale_price: number | null;
  retail_price: number | null;
  image_url: string | null;
  sort_order: number | null;
}

export type EyewearFrameInsert = Omit<EyewearFrame, "id" | "created_at">;
export type EyewearFrameUpdate = Partial<Omit<EyewearFrame, "id" | "created_at">>;
