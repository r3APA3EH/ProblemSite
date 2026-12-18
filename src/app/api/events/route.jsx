/**
 * @fileoverview API Route for event collection operations.
 *
 * Provides :
 * - GET /api/events  — returns the full list of events (public, no auth required)
 * - POST /api/events — creates a new event (requires authentication)
 *
 * @module api/events
 * @requires next/server
 * @requires uuid
 * @requires zod
 * @requires fs/promises
 * @requires path
 * @requires lib/auth
 */

import { NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { events, addEvent, categories } from '@/lib/event-db';
import { getSessionFromCookie } from '@/lib/auth';

/**
 * Path to the events data file.
 * @constant {string}
 */


// ─────────────────────────────────────────────────────────────────────────────
// VALIDATION SCHEMA
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Zod schema for a new event request body.
 * All fields are validated for type, presence, and length before any write occurs.
 *
 * @constant {z.ZodObject}
 */
const createEventSchema = z.object({
    title: z
        .string({ required_error: 'Укажите название' })
        .min(3, 'Название должно содержать не менее 3 символов')
        .max(100, 'Название не должно превышать 100 символов')
        .trim(),

    description: z
        .string({ required_error: 'Укажите описание' })
        .min(10, 'Описание должно содержать не менее 10 символов')
        .max(1000, 'Описание не должно превышать 1000 символов')
        .trim(),

    date: z
        .string({ required_error: 'Укажите дату' })
        // Validates YYYY-MM-DD format
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Укажите дату в формате ГГГГ-ММ-ДД'),

    time: z
        .string({ required_error: 'Укажите время' })
        // Validates HH:MM format
        .regex(/^\d{2}:\d{2}$/, 'Укажите время в формате ЧЧ:ММ'),

    location: z
        .string({ required_error: 'Укажите место' })
        .min(5, 'Место должно содержать не менее 5 символов')
        .max(200, 'Место не должно превышать 200 символов')
        .trim(),

    category: z
        .number({ required_error: 'Выберите категорию' })
        .int('Категория должна быть целым числом')
        .positive('Выберите категорию'),

    maxParticipants: z
        .number({ required_error: "Требуется максимальное количество участников" })
        .int("Максимальное количество участников должно быть целым числом.")
        .min(1, 'Укажите хотя бы одного участника')
        .max(10000, "Максимальное количество участников не может превышать 10000."),

    image: z
        .string()
        .max(500, 'Слишком длинный адрес изображения')
        .optional(),
});


// ─────────────────────────────────────────────────────────────────────────────
// ROUTE HANDLERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/events
 * Returns the full list of events.
 * This endpoint is public — no authentication required.
 *
 * @async
 * @function GET
 * @returns {Promise<NextResponse>} Array of event objects (200) or server error (500)
 *
 * @example
 * // Response type
 * [
 *   {
 *     "id": "uuid",
 *     "title": "Workshop on pottery",
 *     "category": 1,
 *     "date": "2026-03-15",
 *     "time": "14:00",
 *     "location": "The Ceramics Studio, Paris",
 *     "description": "...",
 *     "maxParticipants": 12,
 *     "image": "/events/poterie.jpg"
 *   }
 * ]
 */
export async function GET() {
    try {
        // Read the data file and parse it
        return NextResponse.json(events());
    } catch {
        // Return a generic error — do not expose the file path or system details
        return NextResponse.json(
            { message: 'Не удалось загрузить мероприятия' },
            { status: 500 }
        );
    }
}

/**
 * POST /api/events
 * Creates a new event with a generated UUID.
 * Requires a valid session cookie.
 *
 * @async
 * @function POST
 * @param {Request} request - The incoming HTTP request with event data in the body
 * @returns {Promise<NextResponse>}
 *   - 201 with the new event on success
 *   - 400 if validation fails
 *   - 401 if not authenticated
 *   - 500 if the data file cannot be read or written
 *
 * @example
 * // Request body
 * {
 *   "title": "Acoustic Concert",
 *   "description": "An intimate evening with local artists.",
 *   "date": "2026-06-20",
 *   "time": "20:00",
 *   "location": "Le Petit Théâtre, Nantes",
 *   "category": 2,
 *   "maxParticipants": 50
 * }
 *
 * @example
 * // Response body (201)
 * { "id": "generated-uuid", "title": "Acoustic Concert", ... }
 */
export async function POST(request) {
    // ─────────────────────────────────────────────────────────────────────────
    // STEP 1 : Verify authentication
    // The middleware handles route-level protection, but we also check here
    // for API requests that bypass the middleware (e.g. direct API calls from
    // external clients that do not go through the Next.js frontend).
    // ─────────────────────────────────────────────────────────────────────────
    const session = await getSessionFromCookie();

    if (!session) {
        return NextResponse.json({ message: 'Необходим вход' }, { status: 401 });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 2 : Parse and validate the request body
    // ─────────────────────────────────────────────────────────────────────────
    let body;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ message: 'Некорректные данные запроса' }, { status: 400 });
    }

    const validation = createEventSchema.safeParse(body);

    if (!validation.success) {
        const errors = validation.error.errors.map(err => ({
            field: err.path.join('.'),
            message: err.message,
        }));
        return NextResponse.json({ message: 'Проверьте введённые данные', errors }, { status: 400 });
    }

    const { date, time, category } = validation.data;
    const [year, month, day] = date.split('-').map(Number);
    const [hour, minute] = time.split(':').map(Number);
    const when = new Date(year, month - 1, day, hour, minute);
    if (hour > 23 || minute > 59 || when.getFullYear() !== year || when.getMonth() !== month - 1 || when.getDate() !== day || when <= new Date()) {
        return NextResponse.json({ message: 'Укажите корректные будущие дату и время' }, { status: 400 });
    }
    if (!categories().some(item => Number(item.id) === category)) {
        return NextResponse.json({ message: 'Выберите существующую категорию' }, { status: 400 });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 3 : Read, update, and write the events file
    // ─────────────────────────────────────────────────────────────────────────
    try {


        // Build the new event object from the validated body and a fresh UUID
        const newEvent = {
            ...validation.data,    // Use the validated (and trimmed) data, not the raw body
            time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
            id: uuidv4(),          // Generate a unique identifier for this event
        };

        // Append to the list and persist
        addEvent(newEvent, session.userId);

        // Return 201 Created with the new event
        return NextResponse.json(newEvent, { status: 201 });
    } catch {
        return NextResponse.json(
            { message: 'Не удалось сохранить мероприятие' },
            { status: 500 }
        );
    }
}
