const Database = require('better-sqlite3');
const path = require('path');

class GameDatabase {
  constructor() {
    this.db = new Database(path.join(__dirname, 'nightfall.db'));
    this.db.pragma('journal_mode = WAL');
    this.initialize();
    this.prepareStatements();
  }

  initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        created_at INTEGER DEFAULT (strftime('%s', 'now'))
      );

      CREATE TABLE IF NOT EXISTS players (
        user_id INTEGER PRIMARY KEY,
        x REAL DEFAULT 400,
        y REAL DEFAULT 300,
        hp INTEGER DEFAULT 100,
        max_hp INTEGER DEFAULT 100,
        gems INTEGER DEFAULT 0,
        rank TEXT DEFAULT 'Cidadão',
        zombies_killed INTEGER DEFAULT 0,
        players_saved INTEGER DEFAULT 0,
        inventory TEXT DEFAULT '[]',
        last_save INTEGER DEFAULT (strftime('%s', 'now')),
        FOREIGN KEY (user_id) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS treasury (
        id INTEGER PRIMARY KEY DEFAULT 1,
        gems INTEGER DEFAULT 0,
        tax_rate REAL DEFAULT 0.05,
        CHECK (id = 1)
      );

      CREATE TABLE IF NOT EXISTS chat (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel TEXT DEFAULT 'geral',
        username TEXT,
        rank TEXT,
        message TEXT,
        timestamp INTEGER DEFAULT (strftime('%s', 'now'))
      );

      CREATE TABLE IF NOT EXISTS votes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        proposal_type TEXT,
        proposal_data TEXT,
        created_by TEXT,
        votes_for INTEGER DEFAULT 0,
        votes_against INTEGER DEFAULT 0,
        status TEXT DEFAULT 'active',
        created_at INTEGER DEFAULT (strftime('%s', 'now')),
        expires_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS properties (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER,
        type TEXT,
        x REAL,
        y REAL,
        data TEXT,
        FOREIGN KEY (owner_id) REFERENCES users(id)
      );

      INSERT OR IGNORE INTO treasury (id, gems) VALUES (1, 0);
    `);
  }

  prepareStatements() {
    this.stmts = {
      // Users
      createUser: this.db.prepare('INSERT INTO users (username, password) VALUES (?, ?)'),
      getUser: this.db.prepare('SELECT * FROM users WHERE username = ?'),
      getUserById: this.db.prepare('SELECT * FROM users WHERE id = ?'),
      
      // Players
      createPlayer: this.db.prepare('INSERT INTO players (user_id) VALUES (?)'),
      getPlayer: this.db.prepare('SELECT * FROM players WHERE user_id = ?'),
      updatePlayer: this.db.prepare(`
        UPDATE players 
        SET x=?, y=?, hp=?, gems=?, zombies_killed=?, players_saved=?, inventory=?, rank=?, last_save=strftime('%s', 'now')
        WHERE user_id=?
      `),
      getAllPlayers: this.db.prepare('SELECT users.username, players.* FROM players JOIN users ON players.user_id = users.id'),
      
      // Chat
      saveChat: this.db.prepare('INSERT INTO chat (channel, username, rank, message) VALUES (?, ?, ?, ?)'),
      getRecentChat: this.db.prepare('SELECT * FROM chat WHERE channel = ? ORDER BY id DESC LIMIT 100'),
      
      // Treasury
      getTreasury: this.db.prepare('SELECT * FROM treasury WHERE id = 1'),
      updateTreasury: this.db.prepare('UPDATE treasury SET gems = ? WHERE id = 1'),
      
      // Properties
      createProperty: this.db.prepare('INSERT INTO properties (owner_id, type, x, y, data) VALUES (?, ?, ?, ?, ?)'),
      getPlayerProperties: this.db.prepare('SELECT * FROM properties WHERE owner_id = ?'),
      getAllProperties: this.db.prepare('SELECT * FROM properties'),
      
      // Votes
      createVote: this.db.prepare('INSERT INTO votes (proposal_type, proposal_data, created_by, expires_at) VALUES (?, ?, ?, ?)'),
      getActiveVotes: this.db.prepare('SELECT * FROM votes WHERE status = ? AND expires_at > strftime(\'%s\', \'now\')'),
      updateVoteCount: this.db.prepare('UPDATE votes SET votes_for = ?, votes_against = ? WHERE id = ?'),
      closeVote: this.db.prepare('UPDATE votes SET status = ? WHERE id = ?')
    };
  }

  // User methods
  createUser(username, hashedPassword) {
    try {
      const result = this.stmts.createUser.run(username, hashedPassword);
      this.stmts.createPlayer.run(result.lastInsertRowid);
      return { success: true, userId: result.lastInsertRowid };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  getUser(username) {
    return this.stmts.getUser.get(username);
  }

  // Player methods
  getPlayerData(userId) {
    const player = this.stmts.getPlayer.get(userId);
    if (player) {
      player.inventory = JSON.parse(player.inventory);
    }
    return player;
  }

  savePlayerData(userId, data) {
    this.stmts.updatePlayer.run(
      data.x,
      data.y,
      data.hp,
      data.gems,
      data.zombiesKilled || 0,
      data.playersSaved || 0,
      JSON.stringify(data.inventory || []),
      data.rank || 'Cidadão',
      userId
    );
  }

  // Chat methods
  saveChatMessage(channel, username, rank, message) {
    this.stmts.saveChat.run(channel, username, rank, message);
  }

  getChatHistory(channel) {
    return this.stmts.getRecentChat.all(channel).reverse();
  }

  // Treasury methods
  getTreasuryData() {
    return this.stmts.getTreasury.get();
  }

  addToTreasury(amount) {
    const treasury = this.getTreasuryData();
    this.stmts.updateTreasury.run(treasury.gems + amount);
  }

  removeFromTreasury(amount) {
    const treasury = this.getTreasuryData();
    if (treasury.gems >= amount) {
      this.stmts.updateTreasury.run(treasury.gems - amount);
      return true;
    }
    return false;
  }

  // Rank update logic
  updatePlayerRank(userId, zombiesKilled, playersSaved) {
    let newRank = 'Cidadão';
    
    if (zombiesKilled >= 200) {
      newRank = 'Executor das Sombras';
    } else if (playersSaved >= 50) {
      newRank = 'Guardião Celestial';
    } else if (zombiesKilled >= 100 || playersSaved >= 20) {
      newRank = 'Líder';
    } else if (zombiesKilled >= 50 || playersSaved >= 10) {
      newRank = 'Conselheiro';
    } else if (zombiesKilled >= 20) {
      newRank = 'Guarda';
    } else if (zombiesKilled >= 10) {
      newRank = 'Comerciante';
    } else if (zombiesKilled >= 5) {
      newRank = 'Trabalhador';
    }
    
    return newRank;
  }

  // Property methods
  createProperty(ownerId, type, x, y, data = {}) {
    const result = this.stmts.createProperty.run(
      ownerId,
      type,
      x,
      y,
      JSON.stringify(data)
    );
    return result.lastInsertRowid;
  }

  getPlayerProperties(userId) {
    const properties = this.stmts.getPlayerProperties.all(userId);
    return properties.map(p => ({
      ...p,
      data: JSON.parse(p.data)
    }));
  }

  // Vote methods
  createVote(type, data, createdBy, expiresIn = 86400) {
    const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
    const result = this.stmts.createVote.run(
      type,
      JSON.stringify(data),
      createdBy,
      expiresAt
    );
    return result.lastInsertRowid;
  }

  getActiveVotes() {
    return this.stmts.getActiveVotes.all('active');
  }

  recordVote(voteId, isFor) {
    const vote = this.db.prepare('SELECT * FROM votes WHERE id = ?').get(voteId);
    if (vote) {
      if (isFor) {
        this.stmts.updateVoteCount.run(vote.votes_for + 1, vote.votes_against, voteId);
      } else {
        this.stmts.updateVoteCount.run(vote.votes_for, vote.votes_against + 1, voteId);
      }
    }
  }

  closeVote(voteId, status) {
    this.stmts.closeVote.run(status, voteId);
  }

  // Cleanup
  close() {
    this.db.close();
  }
}

module.exports = GameDatabase;