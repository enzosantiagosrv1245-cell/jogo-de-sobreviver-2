const socket = io();
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');

// Resize canvas
canvas.width = window.innerWidth;
canvas.height = window.innerHeight;

// Sprite loader
const sprites = {
  entities: {},
  items: {},
  special: {},
  tiles: {}
};

const spriteList = {
  entities: ['player', 'zombie', 'shark'],
  items: ['bow', 'bow2', 'arrow', 'blowdart', 'antidote', 'box', 'gem'],
  special: ['angel_wings'],
  tiles: ['grass', 'garage_floor', 'sea', 'bed', 'inventory_grid']
};

let spritesLoaded = 0;
let totalSprites = 0;

// Count total sprites
Object.values(spriteList).forEach(arr => totalSprites += arr.length);

// Load all sprites
function loadSprites(callback) {
  Object.keys(spriteList).forEach(category => {
    spriteList[category].forEach(name => {
      const img = new Image();
      img.onload = () => {
        sprites[category][name] = img;
        spritesLoaded++;
        if (spritesLoaded === totalSprites) {
          callback();
        }
      };
      img.onerror = () => {
        console.error(`Failed to load sprite: ${category}/${name}.png`);
        spritesLoaded++;
        if (spritesLoaded === totalSprites) {
          callback();
        }
      };
      img.src = `/sprites/${category}/${name}.png`;
    });
  });
}

// Game state
const game = {
  player: null,
  players: new Map(),
  zombies: new Map(),
  sharks: new Map(),
  items: new Map(),
  phase: 'day',
  camera: { x: 0, y: 0 },
  keys: {},
  mouseX: 0,
  mouseY: 0,
  worldWidth: 1600,
  worldHeight: 1200,
  spritesReady: false
};

// UI Elements
const loginScreen = document.getElementById('login-screen');
const gameContainer = document.getElementById('game-container');
const errorMsg = document.getElementById('error-message');
const chatMessages = document.getElementById('chat-messages');
const chatInput = document.getElementById('chat-text');
const inventoryGrid = document.getElementById('inventory-grid');

let currentChannel = 'geral';

// Initialize inventory slots
for (let i = 0; i < 10; i++) {
  const slot = document.createElement('div');
  slot.className = 'inventory-slot';
  slot.dataset.slot = i;
  inventoryGrid.appendChild(slot);
}

// Login/Register
document.getElementById('login-btn').addEventListener('click', () => {
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  
  if (!username || !password) {
    errorMsg.textContent = 'Please fill all fields';
    return;
  }
  
  socket.emit('login', { username, password });
});

document.getElementById('register-btn').addEventListener('click', () => {
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  
  if (!username || !password) {
    errorMsg.textContent = 'Please fill all fields';
    return;
  }
  
  if (username.length < 3 || password.length < 4) {
    errorMsg.textContent = 'Username 3+ chars, password 4+ chars';
    return;
  }
  
  socket.emit('register', { username, password });
});

// Socket events
socket.on('register_success', () => {
  showNotification('✅ Account created! Please login.', 'success');
});

socket.on('register_error', (data) => {
  errorMsg.textContent = data.message;
});

socket.on('login_success', (data) => {
  game.player = data.player;
  game.players.set(data.player.id, data.player);
  
  data.gameState.players.forEach(p => {
    if (p.id !== game.player.id) {
      game.players.set(p.id, p);
    }
  });
  
  data.gameState.zombies.forEach(z => game.zombies.set(z.id, z));
  data.gameState.sharks.forEach(s => game.sharks.set(s.id, s));
  
  game.phase = data.gameState.phase;
  
  loginScreen.classList.add('hidden');
  gameContainer.classList.add('active');
  
  updateHUD();
  updatePhaseIndicator();
  updateInventoryUI();
  
  // Load sprites then start game
  if (!game.spritesReady) {
    showNotification('Loading sprites...', 'info');
    loadSprites(() => {
      game.spritesReady = true;
      showNotification('Game ready!', 'success');
      startGame();
    });
  } else {
    startGame();
  }
});

socket.on('login_error', (data) => {
  errorMsg.textContent = data.message;
});

socket.on('player_joined', (player) => {
  game.players.set(player.id, player);
  showNotification(`${player.username} joined the game`);
});

socket.on('player_left', (id) => {
  const player = game.players.get(id);
  if (player) {
    showNotification(`${player.username} left the game`);
    game.players.delete(id);
  }
});

socket.on('player_moved', (data) => {
  const player = game.players.get(data.id);
  if (player) {
    player.x = data.x;
    player.y = data.y;
  }
});

socket.on('players_update', (players) => {
  players.forEach(p => {
    if (p.id === game.player?.id) {
      game.player.hp = p.hp;
      game.player.gems = p.gems;
      game.player.zombiesKilled = p.zombiesKilled;
      game.player.inventory = p.inventory;
      updateHUD();
      updateInventoryUI();
    }
    const existing = game.players.get(p.id);
    if (existing) {
      Object.assign(existing, p);
    }
  });
});

socket.on('phase_change', (data) => {
  game.phase = data.phase;
  updatePhaseIndicator();
  
  if (data.phase === 'night') {
    showNotification('🌙 NIGHT HAS FALLEN! Zombies incoming!', 'danger');
  } else if (data.phase === 'day') {
    showNotification('☀️ Day has arrived! You survived!', 'success');
  }
});

socket.on('zombies_spawned', (zombies) => {
  game.zombies.clear();
  zombies.forEach(z => game.zombies.set(z.id, z));
});

socket.on('zombies_update', (zombies) => {
  zombies.forEach(z => {
    game.zombies.set(z.id, z);
  });
});

socket.on('zombie_killed', (id) => {
  game.zombies.delete(id);
});

socket.on('zombie_damaged', (data) => {
  const zombie = game.zombies.get(data.id);
  if (zombie) zombie.hp = data.hp;
});

socket.on('shark_spawned', (shark) => {
  game.sharks.set(shark.id, shark);
});

socket.on('shark_killed', (id) => {
  game.sharks.delete(id);
});

socket.on('chat_message', (data) => {
  if (data.channel === currentChannel) {
    addChatMessage(data);
  }
});

socket.on('item_dropped', (item) => {
  game.items.set(item.id, item);
});

socket.on('item_picked', (itemId) => {
  game.items.delete(itemId);
});

// Input handlers
document.addEventListener('keydown', (e) => {
  game.keys[e.key.toLowerCase()] = true;
  
  if (e.key === ' ' && game.player) {
    e.preventDefault();
    socket.emit('attack', { x: game.player.x, y: game.player.y });
  }
  
  // Drop item (Q key)
  if (e.key.toLowerCase() === 'q' && game.player) {
    const slot = 0; // Drop first item
    if (game.player.inventory[slot]) {
      socket.emit('drop_item', { slot });
    }
  }
});

document.addEventListener('keyup', (e) => {
  game.keys[e.key.toLowerCase()] = false;
});

canvas.addEventListener('click', (e) => {
  if (!game.player) return;
  
  const worldX = e.clientX + game.camera.x;
  const worldY = e.clientY + game.camera.y;
  
  socket.emit('attack', { x: worldX, y: worldY });
});

canvas.addEventListener('mousemove', (e) => {
  game.mouseX = e.clientX;
  game.mouseY = e.clientY;
});

// Chat
chatInput.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    const message = chatInput.value.trim();
    if (message) {
      socket.emit('chat_message', { channel: currentChannel, message });
      chatInput.value = '';
    }
  }
});

document.querySelectorAll('.chat-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.chat-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    currentChannel = tab.dataset.channel;
    chatMessages.innerHTML = '';
  });
});

// Inventory click
inventoryGrid.addEventListener('click', (e) => {
  const slot = e.target.closest('.inventory-slot');
  if (slot && game.player) {
    const slotIndex = parseInt(slot.dataset.slot);
    const item = game.player.inventory[slotIndex];
    
    if (item) {
      socket.emit('use_item', { slot: slotIndex });
    }
  }
});

// Game loop
function startGame() {
  setInterval(() => {
    if (!game.player) return;
    
    const speed = 3;
    let moved = false;
    
    if (game.keys['w'] || game.keys['arrowup']) {
      game.player.y = Math.max(0, game.player.y - speed);
      moved = true;
    }
    if (game.keys['s'] || game.keys['arrowdown']) {
      game.player.y = Math.min(game.worldHeight, game.player.y + speed);
      moved = true;
    }
    if (game.keys['a'] || game.keys['arrowleft']) {
      game.player.x = Math.max(0, game.player.x - speed);
      moved = true;
    }
    if (game.keys['d'] || game.keys['arrowright']) {
      game.player.x = Math.min(game.worldWidth, game.player.x + speed);
      moved = true;
    }
    
    if (moved) {
      socket.emit('move', { x: game.player.x, y: game.player.y });
    }
    
    updateCamera();
  }, 1000 / 60);
  
  render();
}

function updateCamera() {
  if (!game.player) return;
  
  game.camera.x = game.player.x - canvas.width / 2;
  game.camera.y = game.player.y - canvas.height / 2;
  
  game.camera.x = Math.max(0, Math.min(game.worldWidth - canvas.width, game.camera.x));
  game.camera.y = Math.max(0, Math.min(game.worldHeight - canvas.height, game.camera.y));
}

function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  
  if (!game.spritesReady) {
    ctx.fillStyle = '#fff';
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Loading sprites...', canvas.width / 2, canvas.height / 2);
    requestAnimationFrame(render);
    return;
  }
  
  // Background
  drawBackground();
  
  // Items on ground
  drawItems();
  
  // Entities
  drawPlayers();
  drawZombies();
  drawSharks();
  
  requestAnimationFrame(render);
}

function drawBackground() {
  // Grass (0-800)
  if (sprites.tiles.grass) {
    const pattern = ctx.createPattern(sprites.tiles.grass, 'repeat');
    ctx.fillStyle = pattern;
    ctx.fillRect(-game.camera.x, -game.camera.y, 800, game.worldHeight);
  } else {
    ctx.fillStyle = '#2d5016';
    ctx.fillRect(-game.camera.x, -game.camera.y, 800, game.worldHeight);
  }
  
  // Garage floor (800-1200)
  if (sprites.tiles.garage_floor) {
    const pattern = ctx.createPattern(sprites.tiles.garage_floor, 'repeat');
    ctx.fillStyle = pattern;
    ctx.fillRect(800 - game.camera.x, -game.camera.y, 400, game.worldHeight);
  } else {
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(800 - game.camera.x, -game.camera.y, 400, game.worldHeight);
  }
  
  // Sea (1200-1600)
  if (sprites.tiles.sea) {
    const pattern = ctx.createPattern(sprites.tiles.sea, 'repeat');
    ctx.fillStyle = pattern;
    ctx.fillRect(1200 - game.camera.x, -game.camera.y, 400, game.worldHeight);
  } else {
    ctx.fillStyle = '#1e5f74';
    ctx.fillRect(1200 - game.camera.x, -game.camera.y, 400, game.worldHeight);
  }
}

function drawPlayers() {
  game.players.forEach(player => {
    const x = player.x - game.camera.x;
    const y = player.y - game.camera.y;
    
    // Draw player sprite
    if (sprites.entities.player) {
      ctx.drawImage(sprites.entities.player, x - 16, y - 16, 32, 32);
    } else {
      ctx.fillStyle = player.id === game.player?.id ? '#e94560' : '#4ecdc4';
      ctx.beginPath();
      ctx.arc(x, y, 15, 0, Math.PI * 2);
      ctx.fill();
    }
    
    // Angel Wings for Guardião Celestial
    if (player.rank === 'Guardião Celestial' && sprites.special.angel_wings) {
      ctx.drawImage(sprites.special.angel_wings, x - 24, y - 32, 48, 32);
    }
    
    // Dark aura for Executor das Sombras
    if (player.rank === 'Executor das Sombras') {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
      ctx.beginPath();
      ctx.arc(x, y, 25, 0, Math.PI * 2);
      ctx.fill();
    }
    
    // Name
    ctx.fillStyle = '#fff';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 3;
    ctx.strokeText(player.username, x, y - 25);
    ctx.fillText(player.username, x, y - 25);
    
    // HP bar
    const hpPercent = player.hp / player.maxHp;
    ctx.fillStyle = '#333';
    ctx.fillRect(x - 20, y - 20, 40, 4);
    ctx.fillStyle = hpPercent > 0.5 ? '#4ecdc4' : '#e94560';
    ctx.fillRect(x - 20, y - 20, 40 * hpPercent, 4);
  });
}

function drawZombies() {
  game.zombies.forEach(zombie => {
    const x = zombie.x - game.camera.x;
    const y = zombie.y - game.camera.y;
    
    if (sprites.entities.zombie) {
      ctx.drawImage(sprites.entities.zombie, x - 16, y - 16, 32, 32);
    } else {
      ctx.fillStyle = '#5f9b3c';
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();
    }
    
    // HP
    const hpPercent = zombie.hp / zombie.maxHp;
    ctx.fillStyle = '#333';
    ctx.fillRect(x - 15, y - 18, 30, 3);
    ctx.fillStyle = '#ff6b6b';
    ctx.fillRect(x - 15, y - 18, 30 * hpPercent, 3);
  });
}

function drawSharks() {
  game.sharks.forEach(shark => {
    const x = shark.x - game.camera.x;
    const y = shark.y - game.camera.y;
    
    if (sprites.entities.shark) {
      ctx.drawImage(sprites.entities.shark, x - 20, y - 15, 40, 30);
    } else {
      ctx.fillStyle = '#34495e';
      ctx.beginPath();
      ctx.ellipse(x, y, 20, 10, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function drawItems() {
  game.items.forEach(item => {
    const x = item.x - game.camera.x;
    const y = item.y - game.camera.y;
    
    const sprite = sprites.items[item.type];
    if (sprite) {
      ctx.drawImage(sprite, x - 12, y - 12, 24, 24);
    } else {
      ctx.fillStyle = '#f39c12';
      ctx.beginPath();
      ctx.arc(x, y, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function updateHUD() {
  if (!game.player) return;
  
  document.getElementById('player-name').textContent = game.player.username;
  document.getElementById('hp-text').textContent = `${game.player.hp} / ${game.player.maxHp}`;
  document.getElementById('hp-fill').style.width = `${(game.player.hp / game.player.maxHp) * 100}%`;
  document.getElementById('gems-count').textContent = game.player.gems;
  document.getElementById('zombie-kills').textContent = game.player.zombiesKilled;
  
  const rankBadge = document.getElementById('rank-badge');
  rankBadge.textContent = game.player.rank;
  rankBadge.style.background = getRankColor(game.player.rank);
}

function updateInventoryUI() {
  if (!game.player) return;
  
  const slots = document.querySelectorAll('.inventory-slot');
  slots.forEach((slot, i) => {
    slot.innerHTML = '';
    const item = game.player.inventory[i];
    
    if (item) {
      const sprite = sprites.items[item.type];
      if (sprite) {
        const img = document.createElement('img');
        img.src = sprite.src;
        img.style.maxWidth = '40px';
        img.style.maxHeight = '40px';
        slot.appendChild(img);
      } else {
        slot.textContent = item.type;
      }
      
      if (item.quantity > 1) {
        const qty = document.createElement('span');
        qty.style.position = 'absolute';
        qty.style.bottom = '2px';
        qty.style.right = '4px';
        qty.style.fontSize = '10px';
        qty.style.fontWeight = 'bold';
        qty.textContent = item.quantity;
        slot.appendChild(qty);
      }
    }
  });
}

function updatePhaseIndicator() {
  const indicator = document.getElementById('phase-indicator');
  
  if (game.phase === 'day') {
    indicator.innerHTML = '☀️ DAY';
    indicator.className = 'phase-day';
  } else if (game.phase === 'dusk') {
    indicator.innerHTML = '🌅 DUSK';
    indicator.className = 'phase-dusk';
  } else {
    indicator.innerHTML = '🌙 NIGHT';
    indicator.className = 'phase-night';
  }
}

function addChatMessage(data) {
  const msgDiv = document.createElement('div');
  msgDiv.className = 'chat-message';
  
  const username = document.createElement('span');
  username.className = 'chat-username';
  username.style.color = getRankColor(data.rank);
  username.textContent = `[${data.rank}] ${data.username}:`;
  
  const message = document.createElement('span');
  message.textContent = data.message;
  
  msgDiv.appendChild(username);
  msgDiv.appendChild(message);
  chatMessages.appendChild(msgDiv);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function showNotification(text, type = 'info') {
  const notif = document.createElement('div');
  notif.className = 'notification';
  notif.textContent = text;
  
  if (type === 'danger') notif.style.borderLeftColor = '#ff6b6b';
  if (type === 'success') notif.style.borderLeftColor = '#4ecdc4';
  
  document.getElementById('notifications').appendChild(notif);
  
  setTimeout(() => notif.remove(), 5000);
}

function getRankColor(rank) {
  const colors = {
    'Cidadão': '#95a5a6',
    'Trabalhador': '#3498db',
    'Comerciante': '#f39c12',
    'Guarda': '#2ecc71',
    'Conselheiro': '#9b59b6',
    'Líder': '#e74c3c',
    'Guardião Celestial': '#f1c40f',
    'Executor das Sombras': '#2c3e50'
  };
  return colors[rank] || '#95a5a6';
}

// Resize handler
window.addEventListener('resize', () => {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
});