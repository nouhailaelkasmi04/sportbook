const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static('uploads'));

// Configuration multer pour les uploads de photos
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = 'uploads/terrains/';
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const uniqueName = Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname);
        cb(null, uniqueName);
    }
});

const upload = multer({ 
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
    fileFilter: (req, file, cb) => {
        const allowedTypes = /jpeg|jpg|png|gif|webp/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (mimetype && extname) {
            return cb(null, true);
        } else {
            cb(new Error('Seules les images sont autorisées'));
        }
    }
});

// Créer les dossiers d'upload s'ils n'existent pas
if (!fs.existsSync('uploads')) fs.mkdirSync('uploads');
if (!fs.existsSync('uploads/terrains')) fs.mkdirSync('uploads/terrains');

// Configuration MySQL
const db = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: 'root123',
    database: 'sportbook_db',
    waitForConnections: true,
    connectionLimit: 10
}).promise();

// ============ ROUTES ============

// Test
app.get('/api/health', async (req, res) => {
    res.json({ status: 'OK', message: 'SportBook API OK' });
});

// Tous les terrains
app.get('/api/terrains', async (req, res) => {
    try {
        const [terrains] = await db.query('SELECT * FROM terrains');
        res.json(terrains);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Détail d'un terrain
app.get('/api/terrains/:id', async (req, res) => {
    try {
        const [terrains] = await db.query('SELECT * FROM terrains WHERE id = ?', [req.params.id]);
        res.json(terrains[0] || null);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// INSCRIPTION
app.post('/api/auth/register', async (req, res) => {
    try {
        const { nom, prenom, email, telephone, mot_de_passe } = req.body;
        
        const [existing] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
        if (existing.length > 0) {
            return res.status(400).json({ message: 'Cet email est déjà utilisé' });
        }
        
        const [result] = await db.query(
            'INSERT INTO users (nom, prenom, email, telephone, mot_de_passe, role) VALUES (?, ?, ?, ?, ?, ?)',
            [nom, prenom || '', email, telephone || '', mot_de_passe, 'visiteur']
        );
        
        const token = jwt.sign(
            { id: result.insertId, email, role: 'visiteur', nom },
            'secret_key',
            { expiresIn: '7d' }
        );
        
        res.status(201).json({
            message: 'Inscription réussie',
            token,
            user: { id: result.insertId, nom, prenom, email, role: 'visiteur' }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de l\'inscription' });
    }
});

// CONNEXION
app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, mot_de_passe } = req.body;
        
        const [users] = await db.query('SELECT * FROM users WHERE email = ?', [email]);
        
        if (users.length === 0) {
            return res.status(401).json({ message: 'Email ou mot de passe incorrect' });
        }
        
        const user = users[0];
        
        if (user.mot_de_passe !== mot_de_passe) {
            return res.status(401).json({ message: 'Email ou mot de passe incorrect' });
        }
        
        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role, nom: user.nom },
            'secret_key',
            { expiresIn: '7d' }
        );
        
        res.json({
            message: 'Connexion réussie',
            token,
            user: {
                id: user.id,
                nom: user.nom,
                prenom: user.prenom,
                email: user.email,
                role: user.role
            }
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de la connexion' });
    }
});

// Middleware d'authentification
const auth = (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'Non autorisé' });
    try {
        req.user = jwt.verify(token, 'secret_key');
        next();
    } catch (err) {
        res.status(401).json({ message: 'Token invalide' });
    }
};

// Vérifier admin
const isAdmin = (req, res, next) => {
    if (req.user.role !== 'gestionnaire') {
        return res.status(403).json({ message: 'Accès réservé aux administrateurs' });
    }
    next();
};

// ============ ROUTES NOTES ET AVIS ============

// Ajouter une note pour un terrain
app.post('/api/terrains/:id/note', auth, async (req, res) => {
    try {
        const { note, commentaire } = req.body;
        const terrain_id = req.params.id;
        const utilisateur_id = req.user.id;
        
        const [reservation] = await db.query(
            `SELECT id FROM reservations 
             WHERE utilisateur_id = ? AND terrain_id = ? AND statut = 'confirmee'`,
            [utilisateur_id, terrain_id]
        );
        
        if (reservation.length === 0) {
            return res.status(403).json({ message: 'Vous devez avoir réservé ce terrain pour le noter' });
        }
        
        await db.query(
            `INSERT INTO notes_terrains (terrain_id, utilisateur_id, note, commentaire, est_publie) 
             VALUES (?, ?, ?, ?, 1)
             ON DUPLICATE KEY UPDATE note = ?, commentaire = ?, est_publie = 1`,
            [terrain_id, utilisateur_id, note, commentaire, note, commentaire]
        );
        
        const [avgNote] = await db.query(
            'SELECT AVG(note) as moyenne, COUNT(*) as total FROM notes_terrains WHERE terrain_id = ? AND est_publie = 1',
            [terrain_id]
        );
        
        res.json({ 
            message: 'Note ajoutée avec succès',
            moyenne: avgNote[0].moyenne || 0,
            total: avgNote[0].total || 0
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de l\'ajout de la note' });
    }
});

// Récupérer les notes d'un terrain
app.get('/api/terrains/:id/notes', async (req, res) => {
    try {
        const terrain_id = req.params.id;
        
        const [notes] = await db.query(
            `SELECT n.*, u.nom, u.prenom 
             FROM notes_terrains n
             JOIN users u ON n.utilisateur_id = u.id
             WHERE n.terrain_id = ? AND n.est_publie = 1
             ORDER BY n.date_creation DESC`,
            [terrain_id]
        );
        
        const [avgNote] = await db.query(
            'SELECT AVG(note) as moyenne, COUNT(*) as total FROM notes_terrains WHERE terrain_id = ? AND est_publie = 1',
            [terrain_id]
        );
        
        res.json({
            notes,
            moyenne: avgNote[0].moyenne || 0,
            totalNotes: avgNote[0].total || 0
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur' });
    }
});

// ============ ROUTES MES AVIS ============

app.get('/api/mes-avis', auth, async (req, res) => {
    try {
        const [avis] = await db.query(
            `SELECT n.*, t.nom as terrain_nom, t.type_sport, t.ville
             FROM notes_terrains n
             JOIN terrains t ON n.terrain_id = t.id
             WHERE n.utilisateur_id = ?
             ORDER BY n.date_creation DESC`,
            [req.user.id]
        );
        res.json(avis);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// ============ ROUTES ADMIN AVIS ============

app.get('/api/admin/avis', auth, isAdmin, async (req, res) => {
    try {
        const [avis] = await db.query(
            `SELECT n.*, 
                    u.nom as user_nom, 
                    u.prenom as user_prenom,
                    u.email as user_email,
                    t.nom as terrain_nom,
                    t.type_sport as terrain_type,
                    t.ville as terrain_ville
             FROM notes_terrains n
             JOIN users u ON n.utilisateur_id = u.id
             JOIN terrains t ON n.terrain_id = t.id
             ORDER BY n.date_creation DESC`
        );
        res.json(avis);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/avis/:id', auth, isAdmin, async (req, res) => {
    try {
        const [result] = await db.query('DELETE FROM notes_terrains WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Avis non trouvé' });
        }
        res.json({ message: 'Avis supprimé avec succès' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/avis/:id/moderer', auth, isAdmin, async (req, res) => {
    try {
        const { est_publie } = req.body;
        await db.query('UPDATE notes_terrains SET est_publie = ? WHERE id = ?', [est_publie, req.params.id]);
        res.json({ message: 'Avis modéré avec succès' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// ============ ROUTES FAVORIS ============

app.post('/api/favoris', auth, async (req, res) => {
    try {
        const { terrain_id } = req.body;
        const utilisateur_id = req.user.id;
        
        await db.query(
            'INSERT INTO favoris (utilisateur_id, terrain_id) VALUES (?, ?)',
            [utilisateur_id, terrain_id]
        );
        
        res.json({ message: 'Terrain ajouté aux favoris' });
    } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
            res.status(400).json({ message: 'Déjà dans les favoris' });
        } else {
            console.error(err);
            res.status(500).json({ message: 'Erreur lors de l\'ajout aux favoris' });
        }
    }
});

app.delete('/api/favoris/:terrain_id', auth, async (req, res) => {
    try {
        const terrain_id = req.params.terrain_id;
        const utilisateur_id = req.user.id;
        
        const [result] = await db.query(
            'DELETE FROM favoris WHERE utilisateur_id = ? AND terrain_id = ?',
            [utilisateur_id, terrain_id]
        );
        
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Favori non trouvé' });
        }
        
        res.json({ message: 'Favori supprimé' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de la suppression du favori' });
    }
});

app.get('/api/favoris', auth, async (req, res) => {
    try {
        const utilisateur_id = req.user.id;
        
        const [favoris] = await db.query(
            `SELECT t.* 
             FROM favoris f
             JOIN terrains t ON f.terrain_id = t.id
             WHERE f.utilisateur_id = ?
             ORDER BY f.date_ajout DESC`,
            [utilisateur_id]
        );
        
        res.json(favoris);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de la récupération des favoris' });
    }
});

// ============ STATISTIQUES UTILISATEUR ============

app.get('/api/mes-statistiques', auth, async (req, res) => {
    try {
        const utilisateur_id = req.user.id;
        
        const [totalReservations] = await db.query(
            'SELECT COUNT(*) as total FROM reservations WHERE utilisateur_id = ?',
            [utilisateur_id]
        );
        
        const [totalDepense] = await db.query(
            'SELECT SUM(montant_total) as total FROM reservations WHERE utilisateur_id = ? AND statut = "confirmee"',
            [utilisateur_id]
        );
        
        const [terrainFavori] = await db.query(
            `SELECT t.nom, COUNT(*) as total
             FROM reservations r
             JOIN terrains t ON r.terrain_id = t.id
             WHERE r.utilisateur_id = ? AND r.statut = 'confirmee'
             GROUP BY r.terrain_id
             ORDER BY total DESC
             LIMIT 1`,
            [utilisateur_id]
        );
        
        const [totalFavoris] = await db.query(
            'SELECT COUNT(*) as total FROM favoris WHERE utilisateur_id = ?',
            [utilisateur_id]
        );
        
        const [totalAvis] = await db.query(
            'SELECT COUNT(*) as total FROM notes_terrains WHERE utilisateur_id = ?',
            [utilisateur_id]
        );
        
        res.json({
            totalReservations: totalReservations[0].total || 0,
            totalDepense: totalDepense[0].total || 0,
            terrainFavori: terrainFavori[0]?.nom || 'Aucun',
            totalFavoris: totalFavoris[0].total || 0,
            totalAvis: totalAvis[0].total || 0
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur lors de la récupération des statistiques' });
    }
});

// ============ RÉSERVATIONS ============

app.post('/api/reservations', auth, async (req, res) => {
    try {
        const { terrain_id, date_reservation, duree, cin, nom, prenom, email, telephone } = req.body;
        const utilisateur_id = req.user.id;
        
        const [terrain] = await db.query('SELECT prix_par_heure FROM terrains WHERE id = ?', [terrain_id]);
        
        if (terrain.length === 0) {
            return res.status(404).json({ message: 'Terrain non trouvé' });
        }
        
        const montant_total = terrain[0].prix_par_heure * (duree || 2);
        
        let formattedDate;
        if (date_reservation) {
            formattedDate = date_reservation.replace('T', ' ').replace('Z', '').substring(0, 19);
        } else {
            const now = new Date();
            formattedDate = now.toISOString().replace('T', ' ').replace('Z', '').substring(0, 19);
        }
        
        const [result] = await db.query(
            `INSERT INTO reservations 
             (utilisateur_id, terrain_id, date_reservation, duree, montant_total, statut, cin, nom_client, prenom_client, email_client, telephone_client) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [utilisateur_id, terrain_id, formattedDate, duree || 2, montant_total, 'confirmee', 
             cin || null, nom || null, prenom || null, email || null, telephone || null]
        );
        
        res.status(201).json({ 
            message: 'Réservation effectuée avec succès', 
            reservation_id: result.insertId,
            montant: montant_total
        });
    } catch (err) {
        console.error('Erreur réservation:', err);
        res.status(500).json({ message: 'Erreur lors de la réservation: ' + err.message });
    }
});

app.get('/api/mes-reservations', auth, async (req, res) => {
    try {
        const [reservations] = await db.query(
            `SELECT r.*, t.nom as terrain_nom, t.type_sport, t.adresse, t.prix_par_heure, u.email as user_email
             FROM reservations r
             JOIN terrains t ON r.terrain_id = t.id
             JOIN users u ON r.utilisateur_id = u.id
             WHERE r.utilisateur_id = ?
             ORDER BY r.date_reservation DESC`,
            [req.user.id]
        );
        res.json(reservations);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur' });
    }
});

app.put('/api/reservations/:id/annuler', auth, async (req, res) => {
    try {
        const [result] = await db.query(
            'UPDATE reservations SET statut = "annulee" WHERE id = ? AND utilisateur_id = ?',
            [req.params.id, req.user.id]
        );
        
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Réservation non trouvée' });
        }
        
        res.json({ message: 'Réservation annulée avec succès' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Erreur' });
    }
});

// ============ ROUTES ADMIN ============

app.get('/api/admin/users', auth, isAdmin, async (req, res) => {
    try {
        const [users] = await db.query(
            `SELECT id, nom, prenom, email, telephone, role, date_inscription 
             FROM users 
             WHERE role = 'visiteur' OR role = 'joueur'
             ORDER BY date_inscription DESC`
        );
        res.json(users);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/users/:id', auth, isAdmin, async (req, res) => {
    try {
        const { nom, prenom, email, telephone, role } = req.body;
        await db.query(
            'UPDATE users SET nom = ?, prenom = ?, email = ?, telephone = ?, role = ? WHERE id = ?',
            [nom, prenom, email, telephone, role || 'visiteur', req.params.id]
        );
        res.json({ message: 'Utilisateur modifié' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/users/:id', auth, isAdmin, async (req, res) => {
    try {
        await db.query('DELETE FROM users WHERE id = ?', [req.params.id]);
        res.json({ message: 'Utilisateur supprimé' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/terrains', auth, isAdmin, async (req, res) => {
    try {
        const [terrains] = await db.query('SELECT * FROM terrains');
        res.json(terrains);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/admin/terrains', auth, isAdmin, async (req, res) => {
    try {
        const { nom, type_sport, adresse, ville, prix_par_heure, description, gestionnaire_id } = req.body;
        const [result] = await db.query(
            'INSERT INTO terrains (gestionnaire_id, nom, type_sport, adresse, ville, prix_par_heure, description) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [gestionnaire_id || req.user.id, nom, type_sport, adresse, ville, prix_par_heure, description]
        );
        res.json({ message: 'Terrain ajouté', id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/terrains/:id', auth, isAdmin, async (req, res) => {
    try {
        const { nom, type_sport, adresse, ville, prix_par_heure, description } = req.body;
        await db.query(
            'UPDATE terrains SET nom = ?, type_sport = ?, adresse = ?, ville = ?, prix_par_heure = ?, description = ? WHERE id = ?',
            [nom, type_sport, adresse, ville, prix_par_heure, description, req.params.id]
        );
        res.json({ message: 'Terrain modifié' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/terrains/:id', auth, isAdmin, async (req, res) => {
    try {
        await db.query('DELETE FROM terrains WHERE id = ?', [req.params.id]);
        res.json({ message: 'Terrain supprimé' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== UPLOAD PHOTO TERRAIN ====================

// Upload photo pour un terrain
app.post('/api/admin/terrains/:id/photo', auth, isAdmin, upload.single('photo'), async (req, res) => {
    try {
        const terrainId = req.params.id;
        
        if (!req.file) {
            return res.status(400).json({ message: 'Aucun fichier téléchargé' });
        }
        
        const photoUrl = `/uploads/terrains/${req.file.filename}`;
        
        await db.query('UPDATE terrains SET photo_url = ? WHERE id = ?', [photoUrl, terrainId]);
        
        res.json({ message: 'Photo ajoutée avec succès', photo_url: photoUrl });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// Supprimer photo d'un terrain
app.delete('/api/admin/terrains/:id/photo', auth, isAdmin, async (req, res) => {
    try {
        const terrainId = req.params.id;
        await db.query('UPDATE terrains SET photo_url = NULL WHERE id = ?', [terrainId]);
        res.json({ message: 'Photo supprimée avec succès' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== ROUTES CRÉNEAUX ====================

app.get('/api/admin/creneaux/:terrainId', auth, isAdmin, async (req, res) => {
    try {
        const [creneaux] = await db.query(
            'SELECT * FROM creneaux WHERE terrain_id = ? ORDER BY date_debut ASC',
            [req.params.terrainId]
        );
        res.json(creneaux);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/admin/creneaux', auth, isAdmin, async (req, res) => {
    try {
        const { terrain_id, date_debut, date_fin, statut } = req.body;
        const [result] = await db.query(
            'INSERT INTO creneaux (terrain_id, date_debut, date_fin, statut) VALUES (?, ?, ?, ?)',
            [terrain_id, date_debut, date_fin, statut || 'libre']
        );
        res.json({ message: 'Créneau ajouté', id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/creneaux/:id/statut', auth, isAdmin, async (req, res) => {
    try {
        const { statut } = req.body;
        await db.query('UPDATE creneaux SET statut = ? WHERE id = ?', [statut, req.params.id]);
        res.json({ message: 'Statut mis à jour' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/creneaux/:id', auth, isAdmin, async (req, res) => {
    try {
        await db.query('DELETE FROM creneaux WHERE id = ?', [req.params.id]);
        res.json({ message: 'Créneau supprimé' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== ROUTES PROMOS ====================

app.get('/api/admin/promos', auth, isAdmin, async (req, res) => {
    try {
        const [promos] = await db.query('SELECT * FROM promos ORDER BY date_creation DESC');
        res.json(promos);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/admin/promos', auth, isAdmin, async (req, res) => {
    try {
        const { code, reduction, validite, description } = req.body;
        const [result] = await db.query(
            'INSERT INTO promos (code, reduction, validite, description) VALUES (?, ?, ?, ?)',
            [code, reduction, validite, description]
        );
        res.json({ message: 'Promo ajoutée', id: result.insertId });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/promos/:id', auth, isAdmin, async (req, res) => {
    try {
        await db.query('DELETE FROM promos WHERE id = ?', [req.params.id]);
        res.json({ message: 'Promo supprimée' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Promos actives pour la page d'accueil
app.get('/api/promos/actives', async (req, res) => {
    try {
        const [promos] = await db.query(
            'SELECT * FROM promos WHERE validite >= CURDATE() OR validite IS NULL ORDER BY date_creation DESC LIMIT 3'
        );
        res.json(promos);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== ROUTE SMS ====================

app.post('/api/admin/sms', auth, isAdmin, async (req, res) => {
    try {
        const { numero, message } = req.body;
        console.log(`📱 [SMS SIMULÉ] À: ${numero} | Message: ${message}`);
        res.json({ message: 'SMS envoyé avec succès (simulation)' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== ROUTES ADMIN RÉSERVATIONS ====================

app.delete('/api/admin/reservations/:id', auth, isAdmin, async (req, res) => {
    try {
        const [result] = await db.query('DELETE FROM reservations WHERE id = ?', [req.params.id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ message: 'Réservation non trouvée' });
        }
        res.json({ message: 'Réservation supprimée avec succès' });
    } catch (err) {
        console.error('Erreur suppression:', err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/reservations', auth, isAdmin, async (req, res) => {
    try {
        const [reservations] = await db.query(
            `SELECT 
                r.*,
                u.nom as user_nom,
                u.prenom as user_prenom,
                u.email as user_email,
                u.telephone as user_telephone,
                t.nom as terrain_nom,
                t.type_sport as terrain_type_sport,
                t.adresse as terrain_adresse,
                t.ville as terrain_ville,
                t.prix_par_heure as terrain_prix,
                t.description as terrain_description
             FROM reservations r
             JOIN users u ON r.utilisateur_id = u.id
             JOIN terrains t ON r.terrain_id = t.id
             ORDER BY r.date_creation DESC`
        );
        res.json(reservations);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/reservations/:id/statut', auth, isAdmin, async (req, res) => {
    try {
        const { statut } = req.body;
        await db.query('UPDATE reservations SET statut = ? WHERE id = ?', [statut, req.params.id]);
        res.json({ message: 'Statut mis à jour' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/stats', auth, isAdmin, async (req, res) => {
    try {
        const [totalUsers] = await db.query('SELECT COUNT(*) as total FROM users WHERE role != "gestionnaire"');
        const [totalTerrains] = await db.query('SELECT COUNT(*) as total FROM terrains');
        const [totalReservations] = await db.query('SELECT COUNT(*) as total FROM reservations');
        const [recentReservations] = await db.query(
            `SELECT r.*, u.nom as user_nom, t.nom as terrain_nom 
             FROM reservations r
             JOIN users u ON r.utilisateur_id = u.id
             JOIN terrains t ON r.terrain_id = t.id
             ORDER BY r.date_creation DESC LIMIT 5`
        );
        
        res.json({
            totalUsers: totalUsers[0].total,
            totalTerrains: totalTerrains[0].total,
            totalReservations: totalReservations[0].total,
            recentReservations
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Démarrer
const PORT = 5000;
app.listen(PORT, () => {
    console.log(`\n🚀 SportBook API sur http://localhost:${PORT}`);
    console.log(`👑 Admin: admin@sportbook.com / admin123`);
    console.log(`📅 Routes de réservation actives\n`);
    console.log(`⭐ Routes notes et avis actives`);
    console.log(`❤️ Routes favoris actives`);
    console.log(`📊 Routes statistiques actives`);
    console.log(`💬 Routes gestion des avis actives`);
    console.log(`⏰ Routes créneaux actives`);
    console.log(`🎁 Routes promos actives`);
    console.log(`📷 Routes upload photos actives`);
});