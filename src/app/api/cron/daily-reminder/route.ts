import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import * as webpush from 'web-push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function getTodayBRT(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export async function GET(req: Request) {
  // Protege a rota quando CRON_SECRET estiver configurado na Vercel
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const authHeader = req.headers.get('authorization');
    if (authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  // 1. Keep-alive garantido no Supabase (mesmo se a service role key ainda não estiver configurada)
  if (!serviceRoleKey) {
    const anonClient = createClient(supabaseUrl, anonKey);
    await anonClient.from('profiles').select('id', { count: 'exact', head: true });
    return NextResponse.json({
      ok: true,
      keepAlive: true,
      pushSent: 0,
      note: 'SUPABASE_SERVICE_ROLE_KEY não configurada; apenas keep-alive executado.',
    });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Mantém o banco ativo e busca todas as inscrições de push
  const { data: subs, error: subsError } = await supabase
    .from('push_subscriptions')
    .select('id, user_id, subscription');

  if (subsError) {
    return NextResponse.json({ ok: false, error: subsError.message }, { status: 500 });
  }

  const vapidPublic = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;

  if (!vapidPublic || !vapidPrivate || !subs || subs.length === 0) {
    return NextResponse.json({
      ok: true,
      keepAlive: true,
      pushSent: 0,
      subscriptions: subs?.length ?? 0,
    });
  }

  webpush.setVapidDetails('mailto:contato@yasmin.app', vapidPublic, vapidPrivate);

  const today = getTodayBRT();
  const userIds = Array.from(new Set(subs.map((s) => s.user_id)));

  const [{ data: profiles }, { data: demandasHoje }] = await Promise.all([
    supabase.from('profiles').select('id, nome').in('id', userIds),
    supabase
      .from('demandas')
      .select('user_id, titulo, hora_inicio')
      .in('user_id', userIds)
      .eq('data', today)
      .neq('status', 'concluida')
      .order('hora_inicio', { ascending: true, nullsFirst: false }),
  ]);

  const profileByUser = new Map<string, string>();
  (profiles ?? []).forEach((p) => {
    const primeiroNome = (p.nome || 'Yasmin').trim().split(/\s+/)[0];
    profileByUser.set(p.id, primeiroNome);
  });

  const demandasPorUsuario = new Map<string, { titulo: string; hora_inicio: string | null }[]>();
  (demandasHoje ?? []).forEach((d) => {
    const list = demandasPorUsuario.get(d.user_id) ?? [];
    list.push({ titulo: d.titulo, hora_inicio: d.hora_inicio });
    demandasPorUsuario.set(d.user_id, list);
  });

  let pushSent = 0;
  let pushFailed = 0;

  for (const sub of subs) {
    const nome = profileByUser.get(sub.user_id) || 'Yasmin';
    const tarefas = demandasPorUsuario.get(sub.user_id) ?? [];

    let body: string;
    if (tarefas.length === 0) {
      body = 'Nenhuma atividade registrada para hoje ainda. Que tal anotar seu dia no app?';
    } else if (tarefas.length === 1) {
      body = `Você tem 1 atividade para hoje: "${tarefas[0].titulo}". Bora conferir?`;
    } else {
      body = `Você tem ${tarefas.length} atividades para hoje (ex: "${tarefas[0].titulo}"). Bora conferir?`;
    }

    try {
      await webpush.sendNotification(
        sub.subscription,
        JSON.stringify({
          title: `Bom dia, ${nome}! ☀️`,
          body,
          url: '/',
        })
      );
      pushSent++;
    } catch (err: any) {
      pushFailed++;
      // Remove inscrição expirada/revogada (HTTP 404 ou 410)
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await supabase.from('push_subscriptions').delete().eq('id', sub.id);
      }
    }
  }

  return NextResponse.json({
    ok: true,
    keepAlive: true,
    dateBRT: today,
    pushSent,
    pushFailed,
  });
}
