// File: server.js
// --- DEPENDENCIES ---
const express = require('express');
const mysql = require('mysql2/promise');
const cors = require('cors');
const session = require('express-session');
const bcrypt = require('bcrypt');
const fetch = require('node-fetch');

// --- CONFIGURATION ---
const PORT = process.env.PORT || 3000;
const SALT_ROUNDS = 10;
const OMDb_API_KEY = 'f8a47ffa'; 

// --- INITIALIZE EXPRESS APP ---
const app = express();

// --- DATABASE CONNECTION ---
const dbConfig = {
    host: 'localhost',
    user: 'root',
    password: '',
    database: 'cinema_central'
};

let db;
async function connectToDatabase() {
    try {
        db = await mysql.createPool(dbConfig);
        console.log('Successfully connected to the database.');
    } catch (error) {
        console.error('Error connecting to the database:', error);
        process.exit(1);
    }
}

// --- MIDDLEWARE ---
app.use(cors({
    origin: 'http://localhost', 
    credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(session({
    secret: 'a-very-secret-key-for-your-session',
    resave: false,
    saveUninitialized: true,
    cookie: { secure: false }
}));

// --- AUTH HELPERS ---
const isAdmin = (req, res, next) => {
    if (req.session.userId && req.session.isAdmin) {
        next();
    } else {
        res.status(403).json({ error: 'Forbidden: Admin access required.' });
    }
};

const isAuthenticated = (req, res, next) => {
    if (req.session.userId) {
        next();
    } else {
        res.status(401).json({ error: 'Unauthorized: You must be logged in.' });
    }
};

// --- API ROUTES ---
const apiRouter = express.Router();

// == AUTH ROUTES ==
apiRouter.post('/auth/signup', async (req, res) => {
    const { email, password } = req.body;
    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
    try {
        await db.execute('INSERT INTO users (email, password) VALUES (?, ?)', [email, hashedPassword]);
        res.status(201).json({ success: true });
    } catch (error) {
        res.status(409).json({ error: 'Email already exists.' });
    }
});
apiRouter.post('/auth/login', async (req, res) => {
    const { email, password } = req.body;
    const [rows] = await db.execute('SELECT * FROM users WHERE email = ?', [email]);
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password))) {
        return res.status(401).json({ error: 'Invalid credentials.' });
    }
    req.session.userId = user.id;
    req.session.email = user.email;
    req.session.isAdmin = !!user.is_admin;
    res.json({ success: true, user: { id: user.id, email: user.email, isAdmin: !!user.is_admin } });
});
apiRouter.post('/auth/logout', (req, res) => {
    req.session.destroy(() => res.json({ success: true }));
});
apiRouter.get('/auth/status', (req, res) => {
    if (req.session.userId) {
        res.json({ loggedIn: true, user: { id: req.session.userId, email: req.session.email, isAdmin: req.session.isAdmin } });
    } else {
        res.json({ loggedIn: false });
    }
});

// == OMDb ROUTES ==
apiRouter.get('/omdb/search/:title', isAdmin, async (req, res) => {
    try {
        const title = encodeURIComponent(req.params.title);
        const apiResponse = await fetch(`http://www.omdbapi.com/?s=${title}&apikey=${OMDb_API_KEY}`);
        const data = await apiResponse.json();
        if (data.Response === "False") throw new Error(data.Error);
        res.json(data.Search);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch data from OMDb API.' });
    }
});
apiRouter.get('/omdb/details/:imdbID', isAdmin, async (req, res) => {
    try {
        const imdbID = encodeURIComponent(req.params.imdbID);
        const apiResponse = await fetch(`http://www.omdbapi.com/?i=${imdbID}&apikey=${OMDb_API_KEY}`);
        const data = await apiResponse.json();
        if (data.Response === "False") throw new Error(data.Error);
        res.json(data);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch details from OMDb API.' });
    }
});

// == MOVIE ROUTES ==
apiRouter.get('/movies', async (req, res) => {
    const [movies] = await db.query('SELECT * FROM movies ORDER BY created_at DESC');
    res.json(movies);
});
apiRouter.get('/movies/:id', async (req, res) => {
    const [rows] = await db.execute('SELECT * FROM movies WHERE id = ?', [req.params.id]);
    if (rows.length > 0) res.json(rows[0]); else res.status(404).json({ error: 'Movie not found.' });
});
apiRouter.post('/movies', isAdmin, async (req, res) => {
    const { id, title, description, poster_url, genre, category, rating, year, link_720p, link_1080p, link_4k, watch_url } = req.body;
    if (id) {
        const fields = [title, description, genre, category, rating, year, link_720p, link_1080p, link_4k, watch_url];
        let sql = 'UPDATE movies SET title=?, description=?, genre=?, category=?, rating=?, year=?, link_720p=?, link_1080p=?, link_4k=?, watch_url=?';
        if (poster_url) { sql += ', poster_url=?'; fields.push(poster_url); }
        sql += ' WHERE id=?'; fields.push(id);
        await db.execute(sql, fields);
    } else {
        await db.execute('INSERT INTO movies (title, description, poster_url, genre, category, rating, year, link_720p, link_1080p, link_4k, watch_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [title, description, poster_url, genre, category, rating, year, link_720p, link_1080p, link_4k, watch_url]);
    }
    res.json({ success: true });
});
apiRouter.delete('/movies/:id', isAdmin, async (req, res) => {
    await db.execute('DELETE FROM movies WHERE id = ?', [req.params.id]);
    res.json({ success: true });
});

// == ANALYTICS ROUTES ==
apiRouter.post('/movies/:id/click', async (req, res) => {
    try {
        await db.execute('INSERT INTO movie_clicks (movie_id) VALUES (?)', [req.params.id]);
        res.status(201).json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Failed to record click.' });
    }
});
apiRouter.get('/analytics/movie-clicks', isAdmin, async (req, res) => {
    const [rows] = await db.query(`SELECT m.title, COUNT(mc.id) as click_count FROM movies m JOIN movie_clicks mc ON m.id = mc.movie_id GROUP BY m.id ORDER BY click_count DESC`);
    res.json(rows);
});

// **FIXED** == REQUESTS ROUTES ==
apiRouter.get('/requests', isAdmin, async (req, res) => {
    const [requests] = await db.query(`
        SELECT r.message, COALESCE(u.email, 'Anonymous') as email 
        FROM requests r 
        LEFT JOIN users u ON r.user_id = u.id 
        ORDER BY r.created_at DESC
    `);
    res.json(requests);
});

apiRouter.post('/requests', async (req, res) => {
    try {
        const { message } = req.body;
        if (!message) {
            return res.status(400).json({ error: 'Request message cannot be empty.' });
        }
        const userId = req.session.userId || null;
        await db.execute(
            'INSERT INTO requests (user_id, message) VALUES (?, ?)',
            [userId, message]
        );
        res.status(201).json({ success: true });
    } catch (error) {
        console.error('Error submitting request:', error);
        res.status(500).json({ error: 'An internal server error occurred.' });
    }
});


// == COMMENT & REACTION ROUTES ==
apiRouter.get('/movies/:id/comments', async (req, res) => {
    const [comments] = await db.execute('SELECT c.comment_text, c.created_at, u.email FROM comments c JOIN users u ON c.user_id = u.id WHERE c.movie_id = ? ORDER BY c.created_at DESC', [req.params.id]);
    res.json(comments);
});
apiRouter.post('/movies/:id/comments', isAuthenticated, async (req, res) => {
    const { comment_text } = req.body;
    await db.execute('INSERT INTO comments (movie_id, user_id, comment_text) VALUES (?, ?, ?)', [req.params.id, req.session.userId, comment_text]);
    res.status(201).json({ success: true });
});
apiRouter.get('/movies/:id/reactions', async (req, res) => {
    const [rows] = await db.execute('SELECT reaction_type, COUNT(*) as count FROM reactions WHERE movie_id = ? GROUP BY reaction_type', [req.params.id]);
    const counts = rows.reduce((acc, row) => ({...acc, [row.reaction_type]: row.count}), {});
    res.json(counts);
});
apiRouter.post('/movies/:id/reactions', isAuthenticated, async (req, res) => {
    const { reaction_type } = req.body;
    await db.execute('INSERT INTO reactions (movie_id, user_id, reaction_type) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE reaction_type = ?', [req.params.id, req.session.userId, reaction_type, reaction_type]);
    res.status(201).json({ success: true });
});

// == GEMINI API ROUTE ==
apiRouter.post('/movies/:id/summarize-comments', isAuthenticated, async (req, res) => {
    try {
        const [comments] = await db.execute('SELECT comment_text FROM comments WHERE movie_id = ?', [req.params.id]);
        if (comments.length === 0) {
            return res.json({ summary: 'Not enough comments to generate a summary.' });
        }

        const allComments = comments.map(c => c.comment_text).join('\n');
        const prompt = `Summarize the overall sentiment of the following user comments for a movie in a single, neutral sentence. Comments:\n\n${allComments}`;

        const geminiApiKey = ""; // This will be provided by the environment
        const geminiApiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-05-20:generateContent?key=${geminiApiKey}`;

        const payload = {
            contents: [{ parts: [{ text: prompt }] }]
        };

        const geminiResponse = await fetch(geminiApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        if (!geminiResponse.ok) {
            throw new Error('Failed to get response from Gemini API.');
        }

        const geminiData = await geminiResponse.json();
        const summary = geminiData.candidates[0].content.parts[0].text;
        
        res.json({ summary });

    } catch (error) {
        console.error("Gemini summary error:", error);
        res.status(500).json({ error: 'Failed to generate summary.' });
    }
});

app.use('/api', apiRouter);

// --- ADMIN SEEDER ---
async function createDefaultAdmin() {
    const [rows] = await db.execute('SELECT COUNT(*) as count FROM users');
    if (rows[0].count === 0) {
        const adminEmail = 'admin@example.com';
        const adminPassword = 'password123';
        const hashedPassword = await bcrypt.hash(adminPassword, SALT_ROUNDS);
        await db.execute('INSERT INTO users (email, password, is_admin) VALUES (?, ?, ?)', [adminEmail, hashedPassword, 1]);
        console.log(`✅ Default Admin Created: ${adminEmail} / ${adminPassword}`);
    }
}

// --- START SERVER ---
async function startServer() {
    await connectToDatabase();
    await createDefaultAdmin();
    app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
}

startServer();
