import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );

  // Consulta leve para manter o projeto Supabase ativo no plano gratuito
  const { error } = await supabase
    .from('profiles')
    .select('id', { count: 'exact', head: true });

  return NextResponse.json({
    ok: !error,
    supabase: error ? 'error' : 'alive',
    timestamp: new Date().toISOString(),
  }, { status: error ? 500 : 200 });
}
