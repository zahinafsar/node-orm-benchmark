import 'dotenv/config';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { PostgrestClient } from '@supabase/postgrest-js';
import { drizzle } from 'drizzle-orm/postgres-js';
import { desc, eq, isNotNull } from 'drizzle-orm';
import postgres from 'postgres';
import jwt from 'jsonwebtoken';
import * as schema from './drizzle/schema';

const DATABASE_URL = process.env.DATABASE_URL!;
const DATABASE_API_URL = process.env.DATABASE_API_URL!;
const JWT_SECRET = process.env.JWT_SECRET!;
const PORT = Number(process.env.PORT) || 3333;

const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
const sql = postgres(DATABASE_URL);
const db = drizzle(sql, { schema });

const jwtToken = jwt.sign({ iss: 'lr', role: 'postgres' }, JWT_SECRET);
const postgrest = new PostgrestClient(DATABASE_API_URL, {
	headers: { Authorization: `Bearer ${jwtToken}` },
});

const app = express();

// Real query from libs/core/conversation/src/data/data.ts getAll()
// conversations + contact_channels + contacts + workflows + checkouts + workflow_goals + conversation_messages

app.get('/prisma', async (_req, res) => {
	const start = performance.now();
	const data = await prisma.conversations.findMany({
		orderBy: { created_at: 'desc' },
		take: 100,
		where: {
			is_hidden: false,
			conversation_messages: { some: { sent_at: { not: null } } },
		},
		include: {
			contact_channels: {
				include: {
					contacts: { select: { family_name: true, given_name: true } },
				},
			},
			workflows: { select: { name: true } },
			checkouts: { select: { state: true } },
			workflow_goals: true,
			conversation_messages: {
				select: { direction: true, body: true, created_at: true, sent_at: true, scheduled_for: true },
				where: { sent_at: { not: null } },
			},
		},
	});
	const ms = Math.round((performance.now() - start) * 100) / 100;
	res.json({ orm: 'prisma', ms, count: data.length });
});

app.get('/supabase', async (_req, res) => {
	const start = performance.now();
	const { data, error } = await postgrest
		.from('conversations')
		.select(
			`
			*,
			contact_channels!inner(
				username,
				contacts!inner(family_name, given_name),
				status
			),
			workflows(name),
			checkouts(state),
			workflow_goals(*),
			conversation_messages!inner(direction, body, created_at, sent_at, scheduled_for)
		`
		)
		.eq('is_hidden', false)
		.not('conversation_messages.sent_at', 'is', null)
		.order('created_at', { ascending: false })
		.range(0, 99);
	if (error) {
		res.status(500).json({ error });
		return;
	}
	const ms = Math.round((performance.now() - start) * 100) / 100;
	res.json({ orm: 'supabase/postgrest', ms, count: data?.length });
});

app.get('/drizzle', async (_req, res) => {
	const start = performance.now();
	const data = await db
		.select({
			conversation: schema.conversations,
			contact_channel: {
				username: schema.contact_channels.username,
				status: schema.contact_channels.status,
			},
			contact: {
				family_name: schema.contacts.family_name,
				given_name: schema.contacts.given_name,
			},
			workflow: { name: schema.workflows.name },
			checkout: { state: schema.checkouts.state },
			message: {
				direction: schema.conversation_messages.direction,
				body: schema.conversation_messages.body,
				created_at: schema.conversation_messages.created_at,
				sent_at: schema.conversation_messages.sent_at,
				scheduled_for: schema.conversation_messages.scheduled_for,
			},
		})
		.from(schema.conversations)
		.innerJoin(schema.contact_channels, eq(schema.conversations.channel_id, schema.contact_channels.id))
		.innerJoin(schema.contacts, eq(schema.contact_channels.contact_id, schema.contacts.id))
		.leftJoin(schema.workflows, eq(schema.conversations.workflow_id, schema.workflows.id))
		.leftJoin(schema.checkouts, eq(schema.conversations.checkout_id, schema.checkouts.id))
		.innerJoin(schema.conversation_messages, eq(schema.conversations.id, schema.conversation_messages.conversation_id))
		.where(eq(schema.conversations.is_hidden, false))
		.orderBy(desc(schema.conversations.created_at))
		.limit(100);
	const ms = Math.round((performance.now() - start) * 100) / 100;
	res.json({ orm: 'drizzle', ms, count: data.length });
});

app.get('/raw', async (_req, res) => {
	const start = performance.now();
	const data = await sql`
		SELECT
			c.*,
			cc.username  AS cc_username,
			cc.status    AS cc_status,
			co.given_name,
			co.family_name,
			w.name       AS workflow_name,
			ch.state     AS checkout_state,
			cm.direction,
			cm.body,
			cm.created_at AS msg_created_at,
			cm.sent_at,
			cm.scheduled_for
		FROM conversations c
		INNER JOIN contact_channels cc ON cc.id = c.channel_id
		INNER JOIN contacts co ON co.id = cc.contact_id
		LEFT JOIN workflows w ON w.id = c.workflow_id
		LEFT JOIN checkouts ch ON ch.id = c.checkout_id
		INNER JOIN conversation_messages cm ON cm.conversation_id = c.id
		WHERE c.is_hidden = false
		  AND cm.sent_at IS NOT NULL
		ORDER BY c.created_at DESC
		LIMIT 100
	`;
	const ms = Math.round((performance.now() - start) * 100) / 100;
	res.json({ orm: 'raw', ms, count: data.length });
});

app.listen(PORT, () => {
	console.log(`Benchmark server: http://localhost:${PORT}`);
	console.log(`  GET /prisma   — via Prisma`);
	console.log(`  GET /supabase — via PostgREST`);
	console.log(`  GET /drizzle  — via Drizzle`);
	console.log(`  GET /raw      — via postgres.js (raw SQL)`);
});
