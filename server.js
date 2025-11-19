const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');
const bcrypt = require('bcryptjs');
const GameDatabase = require('./db');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

// Database
const db = new GameDatabase();

// Game state
const gameState = {
  phase: 'day',
  phaseTimer: 0,
  dayDuration: 600000, // 10 min
  duskDuration: 60000, // 1 min
  nightDuration: 240000, // 4 min
  players: new Map(),
  zombies: [],
  sharks: [],
  items: [],
  nextZombieId: 0,
  nextSharkId: 0,
  nextItemId: 0
};

// Item types
const ITEMS = {
  bow: { damage: 20, range: 200, type: 'weapon' },
  bow2: { damage: 15, range: 150, type: 'weapon' },
  blowdart: { damage: 10, range: 100, poison: true, type: 'weapon' },
  antidote: { heal: 50, type: 'consumable' },
  box: { storage: 10, type: 'container' },
  gem: { value: 1, type: 'currency' }
};

// Middleware
app.use(express.static('public'));
app.use(express.json());

// Routes
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    players: gameState.players.size, 
    phase: gameState.phase,
    zombies: gameState.zombies.length,
    sharks: gameState.sharks.length
  });
});

// Socket.io connection
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  // Register
  socket.on('register', async (data) => {
    try {
      const { username, password } = data;
      
      if (!username || !password || username.length < 3 || password.length < 4) {
        socket.emit('register_error', { message: 'Invalid username or password' });
        return;
      }
      
      const hash = await bcrypt.hash(password, 10);
      const result = db.createUser(username, hash);
      
      if (result.success) {
        socket.emit('register_success');
      } else {
        socket.emit('register_error', { message: 'Username already exists' });
      }
    } catch (err) {
      socket.emit('register_error', { message: 'Registration failed' });
    }
  });

  // Login
  socket.on('login', async (data) => {
    try {
      const { username, password } = data;
      const user = db.getUser(username);
      
      if (!user) {
        socket.emit('login_error', { message: 'User not found' });
        return;
      }

      const valid = await bcrypt.compare(password, user.password);
      if (!valid) {
        socket.emit('login_error', { message: 'Invalid password' });
        return;
      }

      const playerData = db.getPlayerData(user.id);
      socket.userId = user.id;
      socket.username = username;

      const player = {
        id: socket.id,
        userId: user.id,
        username,
        x: playerData.x,
        y: playerData.y,
        hp: playerData.hp,
        maxHp: playerData.max_hp,
        gems: playerData.gems,
        rank: playerData.rank,
        zombiesKilled: playerData.zombies_killed,
        playersSaved: playerData.players_saved,
        inventory: playerData.inventory || []
      };

      gameState.players.set(socket.id, player);

      socket.emit('login_success', {
        player: player,
        gameState: {
          phase: gameState.phase,
          players: Array.from(gameState.players.values()),
          zombies: gameState.zombies,
          sharks: gameState.sharks,
          items: gameState.items
        }
      });

      // Load chat history
      ['geral', 'comercio', 'emergencia'].forEach(channel => {
        const history = db.getChatHistory(channel);
        history.forEach(msg => {
          socket.emit('chat_message', {
            channel: msg.channel,
            username: msg.username,
            rank: msg.rank || 'Cidadão',
            message: msg.message,
            timestamp: msg.timestamp * 1000
          });
        });
      });

      socket.broadcast.emit('player_joined', player);
      console.log(`${username} logged in`);
    } catch (err) {
      console.error('Login error:', err);
      socket.emit('login_error', { message: 'Login failed' });
    }
  });

  // Player movement
  socket.on('move', (data) => {
    const player = gameState.players.get(socket.id);
    if (player) {
      player.x = Math.max(0, Math.min(1600, data.x));
      player.y = Math.max(0, Math.min(1200, data.y));
      
      // Check item pickup
      gameState.items = gameState.items.filter(item => {
        const dx = item.x - player.x;
        const dy = item.y - player.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        
        if (dist < 30) {
          // Add to inventory
          const existingSlot = player.inventory.findIndex(i => i && i.type === item.type);
          
          if (existingSlot >= 0 && item.type === 'gem') {
            player.inventory[existingSlot].quantity++;
          } else if (player.inventory.length < 10) {
            player.inventory.push({ type: item.type, quantity: 1 });
          } else {
            return true; // Keep item if inventory full
          }
          
          io.emit('item_picked', item.id);
          return false;
        }
        return true;
      });
      
      io.emit('player_moved', { id: socket.id, x: player.x, y: player.y });
    }
  });

  // Attack
  socket.on('attack', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;

    // Get weapon from inventory
    const weapon = player.inventory.find(i => ITEMS[i.type]?.type === 'weapon');
    const damage = weapon ? ITEMS[weapon.type].damage : 15;
    const range = weapon ? ITEMS[weapon.type].range : 50;
    
    // Check zombie hits
    gameState.zombies.forEach(zombie => {
      const dx = zombie.x - data.x;
      const dy = zombie.y - data.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      
      if (dist < range) {
        zombie.hp -= damage;
        
        if (zombie.hp <= 0) {
          gameState.zombies = gameState.zombies.filter(z => z.id !== zombie.id);
          player.gems += 10;
          player.zombiesKilled++;
          
          // Update rank
          player.rank = db.updatePlayerRank(player.userId, player.zombiesKilled, player.playersSaved);
          
          // Drop gem
          dropItem('gem', zombie.x, zombie.y);
          
          io.emit('zombie_killed', zombie.id);
        } else {
          io.emit('zombie_damaged', { id: zombie.id, hp: zombie.hp });
        }
      }
    });

    // Check shark hits
    gameState.sharks.forEach(shark => {
      const dx = shark.x - data.x;
      const dy = shark.y - data.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      
      if (dist < range) {
        shark.hp -= damage;
        if (shark.hp <= 0) {
          gameState.sharks = gameState.sharks.filter(s => s.id !== shark.id);
          player.gems += 30;
          
          // Drop rare item
          const drops = ['bow', 'blowdart', 'antidote'];
          const drop = drops[Math.floor(Math.random() * drops.length)];
          dropItem(drop, shark.x, shark.y);
          
          io.emit('shark_killed', shark.id);
        }
      }
    });
  });

  // Use item
  socket.on('use_item', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    
    const item = player.inventory[data.slot];
    if (!item) return;
    
    const itemData = ITEMS[item.type];
    
    if (itemData.type === 'consumable') {
      if (item.type === 'antidote') {
        player.hp = Math.min(player.maxHp, player.hp + itemData.heal);
        player.inventory.splice(data.slot, 1);
        io.to(socket.id).emit('notification', { text: `+${itemData.heal} HP`, type: 'success' });
      }
    }
  });

  // Drop item
  socket.on('drop_item', (data) => {
    const player = gameState.players.get(socket.id);
    if (!player) return;
    
    const item = player.inventory[data.slot];
    if (!item) return;
    
    dropItem(item.type, player.x + 30, player.y);
    player.inventory.splice(data.slot, 1);
  });

  // Chat
  socket.on('chat_message', (data) => {
    const player = gameState.players.get(socket.id);
    if (player && data.message && data.message.length <= 200) {
      db.saveChatMessage(data.channel, player.username, player.rank, data.message);
      
      io.emit('chat_message', {
        channel: data.channel,
        username: player.username,
        rank: player.rank,
        message: data.message,
        timestamp: Date.now()
      });
    }
  });

  // Disconnect
  socket.on('disconnect', () => {
    const player = gameState.players.get(socket.id);
    if (player) {
      db.savePlayerData(player.userId, {
        x: player.x,
        y: player.y,
        hp: player.hp,
        gems: player.gems,
        zombiesKilled: player.zombiesKilled,
        playersSaved: player.playersSaved,
        inventory: player.inventory,
        rank: player.rank
      });
      
      gameState.players.delete(socket.id);
      io.emit('player_left', socket.id);
      console.log(`${player.username} disconnected`);
    }
  });
});

// Helper function to drop items
function dropItem(type, x, y) {
  const item = {
    id: `item_${gameState.nextItemId++}`,
    type,
    x,
    y
  };
  gameState.items.push(item);
  io.emit('item_dropped', item);
}

// Game loop
setInterval(() => {
  gameState.phaseTimer += 1000;

  // Phase transitions
  if (gameState.phase === 'day' && gameState.phaseTimer >= gameState.dayDuration) {
    gameState.phase = 'dusk';
    gameState.phaseTimer = 0;
    io.emit('phase_change', { phase: 'dusk' });
  } else if (gameState.phase === 'dusk' && gameState.phaseTimer >= gameState.duskDuration) {
    gameState.phase = 'night';
    gameState.phaseTimer = 0;
    io.emit('phase_change', { phase: 'night' });
    spawnZombies();
  } else if (gameState.phase === 'night' && gameState.phaseTimer >= gameState.nightDuration) {
    gameState.phase = 'day';
    gameState.phaseTimer = 0;
    gameState.zombies = [];
    io.emit('phase_change', { phase: 'day' });
  }

  // Spawn sharks
  if (Math.random() < 0.05 && gameState.sharks.length < 5) {
    const shark = {
      id: `shark_${gameState.nextSharkId++}`,
      x: 1200 + Math.random() * 400,
      y: Math.random() * 1200,
      hp: 50,
      maxHp: 50,
      speed: 1.5
    };
    gameState.sharks.push(shark);
    io.emit('shark_spawned', shark);
  }

  // Update zombies (AI)
  gameState.zombies.forEach(zombie => {
    const nearestPlayer = findNearestPlayer(zombie.x, zombie.y);
    if (nearestPlayer) {
      const dx = nearestPlayer.x - zombie.x;
      const dy = nearestPlayer.y - zombie.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      
      if (dist > 0) {
        zombie.x += (dx / dist) * zombie.speed;
        zombie.y += (dy / dist) * zombie.speed;
      }

      // Attack player
      if (dist < 30) {
        nearestPlayer.hp -= zombie.damage;
        
        if (nearestPlayer.hp <= 0) {
          nearestPlayer.hp = nearestPlayer.maxHp;
          nearestPlayer.gems = Math.floor(nearestPlayer.gems * 0.5);
          nearestPlayer.x = 400;
          nearestPlayer.y = 300;
          
          io.emit('player_died', { 
            id: nearestPlayer.id, 
            username: nearestPlayer.username 
          });
        }
      }
    }
  });

  // Update sharks
  gameState.sharks.forEach(shark => {
    shark.x += (Math.random() - 0.5) * shark.speed;
    shark.y += (Math.random() - 0.5) * shark.speed;
    
    shark.x = Math.max(1200, Math.min(1600, shark.x));
    shark.y = Math.max(0, Math.min(1200, shark.y));
    
    // Attack players in water
    gameState.players.forEach(player => {
      if (player.x > 1200) {
        const dx = player.x - shark.x;
        const dy = player.y - shark.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        
        if (dist < 40) {
          player.hp -= 10;
          if (player.hp <= 0) {
            player.hp = player.maxHp;
            player.gems = Math.floor(player.gems * 0.3);
            player.x = 400;
            player.y = 300;
          }
        }
      }
    });
  });

  // Broadcast updates
  if (gameState.zombies.length > 0) {
    io.emit('zombies_update', gameState.zombies);
  }
  
  io.emit('players_update', Array.from(gameState.players.values()));

}, 1000);

// Spawn zombies
function spawnZombies() {
  const playerCount = gameState.players.size;
  const baseCount = 10;
  const count = baseCount + Math.floor(playerCount / 2) * 5;
  
  for (let i = 0; i < count; i++) {
    const side = Math.floor(Math.random() * 4);
    let x, y;
    
    switch(side) {
      case 0: x = 0; y = Math.random() * 1200; break;
      case 1: x = 1600; y = Math.random() * 1200; break;
      case 2: x = Math.random() * 1600; y = 0; break;
      case 3: x = Math.random() * 1600; y = 1200; break;
    }

    gameState.zombies.push({
      id: `zombie_${gameState.nextZombieId++}`,
      x, y,
      hp: 30,
      maxHp: 30,
      speed: 1 + Math.random() * 0.5,
      damage: 5
    });
  }
  
  io.emit('zombies_spawned', gameState.zombies);
}

// Find nearest player
function findNearestPlayer(x, y) {
  let nearest = null;
  let minDist = Infinity;

  gameState.players.forEach(player => {
    const dx = player.x - x;
    const dy = player.y - y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < minDist) {
      minDist = dist;
      nearest = player;
    }
  });

  return nearest;
}

// Auto-save players every 5 minutes
setInterval(() => {
  gameState.players.forEach(player => {
    db.savePlayerData(player.userId, {
      x: player.x,
      y: player.y,
      hp: player.hp,
      gems: player.gems,
      zombiesKilled: player.zombiesKilled,
      playersSaved: player.playersSaved,
      inventory: player.inventory,
      rank: player.rank
    });
  });
  console.log('Auto-saved all players');
}, 300000);

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, saving all players...');
  gameState.players.forEach(player => {
    db.savePlayerData(player.userId, {
      x: player.x,
      y: player.y,
      hp: player.hp,
      gems: player.gems,
      zombiesKilled: player.zombiesKilled,
      playersSaved: player.playersSaved,
      inventory: player.inventory,
      rank: player.rank
    });
  });
  db.close();
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🌙 Nightfall Society server running on port ${PORT}`);
});