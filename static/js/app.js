// ==========================================================================
 // GLOBAL SAVED BIOMETRIC PROFILE STATE
 // ==========================================================================
 const savedBiometricProfile = {
   height: null,
   weight: null,
   bmi: null,
   category: null,
   timestamp: null,
   isValid: function() {
     return this.height !== null && 
            this.weight !== null && 
            this.bmi !== null && 
            this.category !== null;
   },
   reset: function() {
     this.height = null;
     this.weight = null;
     this.bmi = null;
     this.category = null;
     this.timestamp = null;
   },
   loadFromStorage: function() {
     try {
       const saved = localStorage.getItem('performanceScaleBiometrics');
       if (saved) {
         const data = JSON.parse(saved);
         this.height = data.height;
         this.weight = data.weight;
         this.bmi = data.bmi;
         this.category = data.category;
         this.timestamp = data.timestamp;
         return true;
       }
     } catch (e) {
       console.error('Failed to load saved biometric profile:', e);
     }
     return false;
   },
   saveToStorage: function() {
     const data = {
       height: this.height,
       weight: this.weight,
       bmi: this.bmi,
       category: this.category,
       timestamp: this.timestamp || new Date().toISOString(),
       version: '1.0',
       source: 'camera_manual'
     };
     
     try {
       localStorage.setItem('performanceScaleBiometrics', JSON.stringify(data));
       return true;
     } catch (e) {
       console.error('Failed to save biometric profile:', e);
       return false;
     }
   },
   updateFromLiveData: function(liveData) {
     if (liveData && liveData.height > 0 && liveData.weight > 0) {
       this.height = liveData.height;
       this.weight = liveData.weight;
       this.bmi = liveData.bmi;
       this.category = liveData.category;
       this.timestamp = new Date().toISOString();
       this.source = 'arduino';
       return true;
     }
     return false;
   }
 };
   // Load saved profile on page load
 savedBiometricProfile.loadFromStorage();
// ==========================================================================
// ENHANCED BIOMETRIC MANAGER
// ==========================================================================
class EnhancedBiometricManager {
  constructor() {
    this.locked = false;
    this.theme = 'light';
    this.loadFromStorage();
    this.initTheme();
  }

  getDataManager() {
    return typeof cameraBiometricManager !== 'undefined' ? cameraBiometricManager : null;
  }

  loadFromStorage() {
    try {
      const saved = localStorage.getItem('performanceScaleBiometrics');
      if (saved) {
        const data = JSON.parse(saved);
        this.locked = data.locked || false;
        return true;
      }
    } catch (e) {
      console.error('Failed to load biometric data:', e);
    }
    return false;
  }

  save() {
    const dm = this.getDataManager();
    if (!dm || !dm.hasValidData()) {
      this.showToast('Measure height with camera and enter weight (kg)', 'error');
      return false;
    }

    const data = dm.getCurrentData();
    savedBiometricProfile.height = data.height;
    savedBiometricProfile.weight = data.weight;
    savedBiometricProfile.bmi = data.bmi;
    savedBiometricProfile.category = data.category;
    savedBiometricProfile.timestamp = new Date().toISOString();
    savedBiometricProfile.saveToStorage();

    fetch('/api/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        height: savedBiometricProfile.height,
        weight: savedBiometricProfile.weight,
        bmi: savedBiometricProfile.bmi,
        category: savedBiometricProfile.category
      })
    }).catch(err => console.warn('Server profile sync failed:', err));

    this.displaySavedProfile();
    this.showToast('Profile saved (camera height + manual weight)', 'success');
    return true;
  }

  displaySavedProfile() {
    if (!savedBiometricProfile.isValid()) return;

    const display = document.getElementById('savedProfileDisplay');
    const grid = document.getElementById('savedProfileGrid');
    const timestampText = document.getElementById('savedTimestampText');

    if (!display || !grid || !timestampText) return;

    const bmiCategory = savedBiometricProfile.category || 'NO DATA';
    let categoryClass = '';
    if (bmiCategory === 'UNDERWEIGHT') categoryClass = 'category-underweight';
    else if (bmiCategory === 'NORMAL') categoryClass = 'category-normal';
    else if (bmiCategory === 'OVERWEIGHT') categoryClass = 'category-overweight';
    else if (bmiCategory === 'OBESE') categoryClass = 'category-obese';

    const savedTime = savedBiometricProfile.timestamp ? new Date(savedBiometricProfile.timestamp) : new Date();
    const formattedTime = savedTime.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    grid.innerHTML = `
      <div class="saved-profile-item">
        <div class="saved-profile-label"><span class="material-icons-round">height</span> HEIGHT</div>
        <div class="saved-profile-value">${savedBiometricProfile.height.toFixed(1)}<span class="saved-profile-unit">cm</span></div>
      </div>
      <div class="saved-profile-item">
        <div class="saved-profile-label"><span class="material-icons-round">monitor_weight</span> WEIGHT</div>
        <div class="saved-profile-value">${savedBiometricProfile.weight.toFixed(1)}<span class="saved-profile-unit">kg</span></div>
      </div>
      <div class="saved-profile-item">
        <div class="saved-profile-label"><span class="material-icons-round">calculate</span> BODY MASS INDEX</div>
        <div class="saved-profile-value">${savedBiometricProfile.bmi.toFixed(1)}</div>
        <div class="saved-profile-category ${categoryClass}">${bmiCategory}</div>
      </div>
      <div class="saved-profile-item">
        <div class="saved-profile-label"><span class="material-icons-round">lock</span> PROFILE STATUS</div>
        <div class="saved-profile-value">${this.locked ? '🔒 LOCKED' : '🔓 UNLOCKED'}</div>
      </div>`;

    timestampText.textContent = `Saved on: ${formattedTime}`;
    display.classList.add('show');
    setTimeout(() => display.classList.remove('show'), 10000);
  }

  lock() {
    if (!savedBiometricProfile.isValid()) {
      this.showToast('Complete biometrics at Measure / Update first', 'error');
      return;
    }
    this.locked = true;
    savedBiometricProfile.saveToStorage();
    this.updateUI();
    this.showToast('Biometric profile locked', 'success');
  }

  unlock() {
    this.locked = false;
    savedBiometricProfile.saveToStorage();
    this.updateUI();
    this.showToast('Biometric profile unlocked', 'info');
  }

  updateUI() {
    const lockToggle = document.getElementById('lockToggle');
    const lockStatus = document.getElementById('lockStatus');
    const heightCard = document.getElementById('heightCard');
    const weightCard = document.getElementById('weightCard');
    if (this.locked) {
      lockToggle?.classList.add('active');
      if (lockStatus) lockStatus.style.display = 'flex';
      heightCard?.classList.add('locked');
      weightCard?.classList.add('locked');
    } else {
      lockToggle?.classList.remove('active');
      if (lockStatus) lockStatus.style.display = 'none';
      heightCard?.classList.remove('locked');
      weightCard?.classList.remove('locked');
    }
  }

  showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    const toastMessage = document.getElementById('toastMessage');
    if (!toast || !toastMessage) return;
    toastMessage.textContent = message;
    toast.className = 'toast';
    const icon = toast.querySelector('.toast-icon');
    const colors = { success: 'var(--scale-green)', error: 'var(--scale-red)', info: 'var(--scale-blue)', warning: 'var(--scale-orange)' };
    const icons = { success: 'check_circle', error: 'error', info: 'info', warning: 'warning' };
    if (icon) {
      icon.textContent = icons[type] || 'info';
      icon.style.color = colors[type] || colors.info;
    }
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3000);
  }

  initTheme() {
    this.theme = localStorage.getItem('performanceScaleTheme') || 'light';
    document.body.classList.toggle('theme-dark', this.theme === 'dark');
  }

  toggleTheme() {
    this.theme = this.theme === 'light' ? 'dark' : 'light';
    document.body.classList.toggle('theme-dark');
    localStorage.setItem('performanceScaleTheme', this.theme);
  }

  isLocked() {
    return this.locked;
  }
}

class SportsProfileManager {
  constructor() {
    this.sportRoles = {
      football: ['striker', 'midfielder', 'defender', 'goalkeeper', 'winger', 'full-back', 'attacking-midfielder'],
      running: ['daily-training', 'long-distance', 'marathon', 'trail-running', 'sprint', 'recovery-runs', 'stability-running'],
      cricket: ['batsman', 'fast-bowler', 'spin-bowler', 'all-rounder', 'wicket-keeper', 'fielder', 'power-hitter'],
      basketball: ['point-guard', 'shooting-guard', 'small-forward', 'power-forward', 'center', 'forward'],
      tennis: ['baseline-player', 'serve-volley', 'all-court', 'defensive-counter-puncher']
    };
  }

  updateRoleOptions(sport) {
    const roleSelect = document.getElementById('roleSelect');
    if (!roleSelect) return;
    const roles = this.sportRoles[sport] || [];
    roleSelect.innerHTML = '<option value="">Select position/role</option>';
    roles.forEach(role => {
      const option = document.createElement('option');
      option.value = role;
      option.textContent = role.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      roleSelect.appendChild(option);
    });
    roleSelect.disabled = roles.length === 0;
  }

  generateExplanationPanel(scores) {
    const panel = document.getElementById('explanationPanel');
    if (!panel) return;
    panel.classList.add('show');
    Object.keys(scores).forEach(key => {
      const bar = document.getElementById(`${key}Bar`);
      const scoreEl = document.getElementById(`${key}Score`);
      if (bar && scoreEl) {
        const value = key === 'weight' ? 100 - scores[key] : scores[key];
        setTimeout(() => {
          bar.style.width = `${value}%`;
          scoreEl.textContent = `${value}%`;
        }, 300);
      }
    });
  }

  saveProfile(profile) {
    return fetch('/api/sports-profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(profile)
    }).catch(err => console.warn('Sports profile save failed:', err));
  }

  async loadProfile() {
    try {
      const res = await fetch('/api/sports-profile', { headers: { 'Accept': 'application/json' } });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.profile || null;
    } catch (err) {
      console.warn('Sports profile load failed:', err);
      return null;
    }
  }

  applyProfileToForm(profile) {
    if (!profile) return;
    const gender = document.getElementById('genderSelect');
    const sport = document.getElementById('sportSelect');
    const role = document.getElementById('roleSelect');
    const skill = document.getElementById('skillSelect');
    const surface = document.getElementById('surfaceSelect');
    const age = document.getElementById('ageInput');

    if (gender) gender.value = profile.gender || '';
    if (sport) sport.value = profile.sport || '';
    this.updateRoleOptions(profile.sport || '');
    if (role) role.value = profile.role || '';
    if (skill) skill.value = profile.skill || '';
    if (surface) surface.value = profile.surface || '';
    if (age && profile.age) age.value = profile.age;

    const injuryYes = document.querySelector('.toggle-btn[data-value="true"]');
    const injuryNo = document.querySelector('.toggle-btn[data-value="false"]');
    if (profile.injury_history === true || profile.injury_history === 1) {
      injuryNo?.classList.remove('active');
      injuryYes?.classList.add('active');
    } else if (profile.injury_history === false || profile.injury_history === 0) {
      injuryYes?.classList.remove('active');
      injuryNo?.classList.add('active');
    }
  }
}

function getBMIRecommendationText(bmiCategory) {
  const recommendations = {
    UNDERWEIGHT: 'Based on your SAVED BMI, we recommend <strong>lightweight cushioned shoes</strong> to maximize agility and speed while providing adequate support for your body type.',
    NORMAL: 'Based on your SAVED BMI, we recommend <strong>balanced performance sports shoes</strong> that offer a good mix of cushioning, stability, and responsiveness.',
    OVERWEIGHT: 'Based on your SAVED BMI, we recommend <strong>shock-absorbing & stability-focused shoes</strong> to provide extra support and impact protection for your joints.',
    OBESE: 'Based on your SAVED BMI, we recommend <strong>maximum cushioning & injury-preventive shoes</strong> with enhanced support features to protect your joints during physical activity.'
  };
  return recommendations[bmiCategory] || 'Based on your SAVED BMI profile, we have selected appropriate shoes for your needs.';
}

function createShoeCard(shoe) {
  const card = document.createElement('div');
  card.className = 'shoe-card';
  if (shoe.is_best_match) card.classList.add('best-match');
  else if (shoe.is_closest_match) card.classList.add('closest-match');

  const stars = '★'.repeat(Math.floor(shoe.rating)) + '☆'.repeat(5 - Math.floor(shoe.rating));
  const cardContent = document.createElement('div');
  cardContent.className = 'shoe-card-content';

  cardContent.innerHTML = `
    <div class="shoe-card-header">
      ${shoe.is_best_match || shoe.is_closest_match ? `<div class="match-badge">${shoe.is_best_match ? '🏆 BEST MATCH' : '🎯 CLOSE MATCH'}</div>` : ''}
      <div class="match-percentage">0%</div>
      <div class="text-tertiary">Match Score</div>
    </div>`;

  const imageContainer = document.createElement('div');
  imageContainer.className = 'shoe-image-container';
  imageContainer.innerHTML = `<div class="shoe-brand-badge">${shoe.brand}</div>`;
  const img = document.createElement('img');
  img.className = 'shoe-image skeleton';
  img.alt = shoe.name;
  img.loading = 'lazy';
  img.onload = () => { img.classList.remove('skeleton'); img.classList.add('loaded'); };
  img.onerror = () => {
    img.style.display = 'none';
    const errorDiv = document.createElement('div');
    errorDiv.className = 'shoe-image-error';
    errorDiv.innerHTML = `<span class="material-icons-round">image_not_supported</span><div>${shoe.brand} ${shoe.name}</div>`;
    imageContainer.appendChild(errorDiv);
  };
  img.src = shoe.image;
  imageContainer.appendChild(img);
  cardContent.appendChild(imageContainer);

  const detailsDiv = document.createElement('div');
  detailsDiv.className = 'shoe-details';
  detailsDiv.innerHTML = `
    <h3 class="shoe-name">${shoe.name}</h3>
    <div class="shoe-price"><span class="price-currency">₹</span>${shoe.price.toLocaleString('en-IN')}${shoe.discount ? `<span class="price-savings">${shoe.discount}% OFF</span>` : ''}</div>
    ${shoe.originalPrice ? `<div class="price-range">M.R.P: <s>₹${shoe.originalPrice.toLocaleString('en-IN')}</s></div>` : ''}
    <div class="shoe-badges">
      <span class="shoe-badge surface"><span class="material-icons-round" style="font-size: 1.4rem;">texture</span>${
        shoe.gender === 'male' ? 'Men' : (shoe.gender === 'female' ? 'Women' : 'Unisex')
      }</span>
      <span class="shoe-badge skill"><span class="material-icons-round" style="font-size: 1.4rem;">grade</span>${shoe.rating.toFixed(1)}/5</span>
    </div>
    <div style="margin-bottom: var(--spacing-md);">
      <div style="font-size: 1.2rem; color: var(--text-tertiary); margin-bottom: var(--spacing-xs);">Why this match:</div>
      <ul style="list-style: none; padding: 0;">
        ${(shoe.match_details || []).slice(0, 3).map(detail => `<li style="padding: var(--spacing-xs) 0; color: var(--text-secondary); font-size: 1.3rem; display: flex; align-items: center; gap: var(--spacing-xs);"><span class="material-icons-round" style="font-size: 1.6rem; color: var(--accent-primary);">check</span>${detail}</li>`).join('')}
      </ul>
    </div>
    <ul class="shoe-benefits">${(shoe.key_benefits || []).map(b => `<li>${b}</li>`).join('')}</ul>
    <div class="shoe-rating"><div class="stars" style="color: #ffd700;">${stars}</div><span>${shoe.rating.toFixed(1)} (${(shoe.reviews || 0).toLocaleString()} reviews)</span></div>`;

  const contentDiv = document.createElement('div');
  contentDiv.className = 'shoe-content';
  contentDiv.appendChild(detailsDiv);
  const ctaDiv = document.createElement('div');
  ctaDiv.className = 'shoe-cta';
  ctaDiv.innerHTML = `<a href="${shoe.link}" target="_blank" rel="noopener noreferrer" class="view-product-btn"><span class="material-icons-round">open_in_new</span>Buy Now on ${shoe.brand}</a>`;
  contentDiv.appendChild(ctaDiv);
  cardContent.appendChild(contentDiv);
  card.appendChild(cardContent);
  return card;
}

function setupCardHoverEffects(card) {
  card.addEventListener('mousemove', (e) => {
    const cardRect = card.getBoundingClientRect();
    const rotateX = ((e.clientY - cardRect.top - cardRect.height / 2) / (cardRect.height / 2)) * 5;
    const rotateY = ((cardRect.width / 2 - (e.clientX - cardRect.left)) / (cardRect.width / 2)) * 5;
    card.style.transform = `translateY(-12px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) scale(1.02)`;
  });
  card.addEventListener('mouseleave', () => {
    card.style.transform = 'translateY(0) rotateX(0) rotateY(0) scale(1)';
  });
}

function animateMatchPercentages(recommendations) {
  document.querySelectorAll('.match-percentage').forEach((element, index) => {
    const targetValue = recommendations[index]?.match_percentage || 0;
    const startTime = Date.now();
    const duration = 1500 + index * 300;
    const animate = () => {
      const progress = Math.min((Date.now() - startTime) / duration, 1);
      const easeProgress = 1 - Math.pow(1 - progress, 3);
      element.textContent = `${Math.floor(easeProgress * targetValue)}%`;
      if (progress < 1) requestAnimationFrame(animate);
      else element.textContent = `${targetValue}%`;
    };
    setTimeout(() => requestAnimationFrame(animate), 200 * index);
  });
}

function displayRecommendations(recommendations) {
  const grid = document.getElementById('recommendationsGrid');
  grid.innerHTML = '';
  const bmiCategory = savedBiometricProfile.category;
  const bmiValue = savedBiometricProfile.bmi;
  const headerDiv = document.createElement('div');
  headerDiv.className = 'loading';
  headerDiv.style.cssText = 'grid-column:1/-1;text-align:center;padding:var(--spacing-xl);background:var(--surface-secondary);border-radius:var(--radius-lg);margin-bottom:var(--spacing-lg);';
  headerDiv.innerHTML = `
    <h3 style="font-family:var(--font-display);font-size:2rem;font-weight:700;">Saved BMI Analysis: ${bmiCategory}</h3>
    <p style="font-size:1.6rem;color:var(--text-secondary);max-width:800px;margin:var(--spacing-sm) auto;">${getBMIRecommendationText(bmiCategory)}</p>
    <p style="margin-top:var(--spacing-md);"><strong>BMI:</strong> ${bmiValue.toFixed(1)}</p>`;
  grid.appendChild(headerDiv);
  recommendations.forEach(shoe => {
    const card = createShoeCard(shoe);
    setupCardHoverEffects(card);
    grid.appendChild(card);
    addTryNowButton(card, shoe);
  });
  setTimeout(() => animateMatchPercentages(recommendations), 400);
}

function renderBiometricSummary(live = null) {
  const hint = document.getElementById('bioSetupHint');
  const hintText = document.getElementById('bioSetupHintText');
  const sourceLabel = document.getElementById('bioSourceLabel');
  const hEl = document.getElementById('heightValue');
  const wEl = document.getElementById('weightValue');
  const bmiEl = document.getElementById('bmi');
  const catEl = document.getElementById('category');
  if (!hEl) return;

  const connected = !!(live && live.connected);
  // When Arduino is connected, prefer live numbers even if weight is still 0
  // (empty scale) so the UI proves the link is alive.
  let height;
  let weight;
  let bmi;
  let category;
  if (connected && live) {
    height = Number(live.height) || 0;
    weight = Number(live.weight) || 0;
    bmi = Number(live.bmi) || 0;
    category = live.category || 'NO DATA';
  } else {
    height = savedBiometricProfile.height || 0;
    weight = savedBiometricProfile.weight || 0;
    bmi = savedBiometricProfile.bmi || 0;
    category = savedBiometricProfile.category || 'NO DATA';
  }

  hEl.textContent = height > 0 ? Number(height).toFixed(1) : (connected ? '0.0' : '—');
  if (wEl) wEl.textContent = (connected || weight > 0) ? Number(weight).toFixed(1) : '—';
  if (bmiEl) bmiEl.textContent = bmi > 0 ? Number(bmi).toFixed(1) : (connected ? '—' : '—');
  if (catEl) {
    catEl.textContent = category || 'NO DATA';
    const map = {
      UNDERWEIGHT: 'category-underweight',
      NORMAL: 'category-normal',
      OVERWEIGHT: 'category-overweight',
      OBESE: 'category-obese'
    };
    catEl.className = 'biometric-category ' + (map[category] || '');
  }

  if (sourceLabel) {
    if (connected) {
      const port = live.serial_port ? ` (${live.serial_port})` : '';
      sourceLabel.textContent = `Live Arduino${port} · ${live.status || 'connected'}`;
    } else if (savedBiometricProfile.isValid()) {
      sourceLabel.textContent = 'Saved profile · Measure / Update or connect Arduino for live';
    } else {
      sourceLabel.textContent = 'Live Arduino scale when connected • or Measure / Update';
    }
  }

  if (hint) {
    const ready = height > 0 && weight > 5;
    if (ready) {
      hint.style.display = 'none';
    } else {
      hint.style.display = 'flex';
      if (hintText) {
        if (live && !live.connected) {
          hintText.innerHTML = `Arduino not connected (${live.status || 'waiting'}). Replug USB and restart the app.`;
        } else if (connected && weight <= 0 && height <= 0) {
          hintText.innerHTML = 'Arduino linked — stand under the ultrasonic sensor <em>and</em> on the load cell. Raw: <code>' +
            (live.last_line || 'waiting…') + '</code>';
        } else if (connected && weight <= 0) {
          hintText.innerHTML = 'Height updating; weight is 0 — stand on the scale (check HX711 wiring/calibration if it never moves).';
        } else if (connected && height <= 0) {
          hintText.innerHTML = 'Weight updating; height is 0 — stand under the HC-SR04 (check TRIG/ECHO pins 9/10).';
        } else {
          hintText.innerHTML = 'Stand on the Arduino scale for live readings, or click <strong>Measure / Update</strong>.';
        }
      }
    }
  }
}

async function pollLiveArduino() {
  try {
    const res = await fetch('/data', { cache: 'no-store' });
    if (!res.ok) return;
    const live = await res.json();
    if (live.connected && live.height > 50 && live.weight > 5) {
      savedBiometricProfile.updateFromLiveData(live);
      savedBiometricProfile.saveToStorage();
    }
    renderBiometricSummary(live);
  } catch (_) {
    /* keep last UI */
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const biometricManager = new EnhancedBiometricManager();
  const sportsProfileManager = new SportsProfileManager();

  renderBiometricSummary();
  pollLiveArduino();
  setInterval(pollLiveArduino, 1500);
  if (savedBiometricProfile.isValid()) {
    biometricManager.displaySavedProfile();
  }
  biometricManager.updateUI();

  document.getElementById('themeToggle')?.addEventListener('click', () => biometricManager.toggleTheme());
  document.getElementById('sportSelect')?.addEventListener('change', (e) => sportsProfileManager.updateRoleOptions(e.target.value));
  const existingSport = document.getElementById('sportSelect')?.value;
  if (existingSport) sportsProfileManager.updateRoleOptions(existingSport);
  sportsProfileManager.loadProfile().then(profile => sportsProfileManager.applyProfileToForm(profile));
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.toggle-btn').forEach(b => b.classList.remove('active'));
      this.classList.add('active');
    });
  });
  document.getElementById('lockToggle')?.addEventListener('click', () => {
    if (biometricManager.isLocked()) document.getElementById('unlockModal')?.classList.add('show');
    else biometricManager.lock();
  });
  document.getElementById('confirmUnlock')?.addEventListener('click', () => {
    biometricManager.unlock();
    document.getElementById('unlockModal')?.classList.remove('show');
  });
  document.getElementById('cancelUnlock')?.addEventListener('click', () => {
    document.getElementById('unlockModal')?.classList.remove('show');
  });

  document.getElementById('getRecommendations')?.addEventListener('click', () => {
    if (!savedBiometricProfile.isValid()) {
      biometricManager.showToast('Set up biometrics first — click Measure / Update', 'warning');
      return;
    }
    const profile = {
      gender: document.getElementById('genderSelect').value,
      sport: document.getElementById('sportSelect').value,
      brand: 'adidas',
      role: document.getElementById('roleSelect').value,
      skill: document.getElementById('skillSelect').value,
      surface: document.getElementById('surfaceSelect').value,
      injuryHistory: document.querySelector('.toggle-btn.active')?.dataset.value === 'true',
      age: parseInt(document.getElementById('ageInput').value, 10) || 25,
      height: savedBiometricProfile.height,
      weight: savedBiometricProfile.weight,
      bmi: savedBiometricProfile.bmi,
      bmiCategory: savedBiometricProfile.category
    };
    if (!profile.gender || !profile.sport || !profile.skill || !profile.surface) {
      biometricManager.showToast('Please select all required fields', 'warning');
      return;
    }
    sportsProfileManager.saveProfile(profile);
    const grid = document.getElementById('recommendationsGrid');
    grid.innerHTML = '<div class="loading" style="grid-column:1/-1;justify-content:center;padding:var(--spacing-xxl);"><span class="material-icons-round" style="animation:spin 1s linear infinite;">sync</span> Analyzing profile...</div>';

    fetch('/api/recommendations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(profile)
    })
      .then(res => { if (!res.ok) throw new Error('Server returned ' + res.status); return res.json(); })
      .then(data => {
        const recommendations = data.recommendations || [];
        if (!recommendations.length) {
          grid.innerHTML = '<div class="loading" style="grid-column:1/-1;text-align:center;padding:var(--spacing-xxl);">No matches found. Try adjusting your profile.</div>';
          biometricManager.showToast('No matches found', 'warning');
          return;
        }
        displayRecommendations(recommendations);
        sportsProfileManager.generateExplanationPanel(recommendations[0].explanation);
        biometricManager.showToast(`Found ${recommendations.length} Adidas recommendations`, 'success');
        window.lastDisplayedRecommendations = { recommendations, profile };
      })
      .catch(err => {
        console.error(err);
        grid.innerHTML = '<div class="loading" style="grid-column:1/-1;text-align:center;padding:var(--spacing-xxl);color:var(--scale-red);">Failed to load recommendations.</div>';
        biometricManager.showToast('Failed to fetch recommendations from server', 'error');
      });
  });

  document.querySelector('.saved-profile-header')?.addEventListener('click', () => {
    document.getElementById('savedProfileDisplay')?.classList.add('show');
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.getElementById('unlockModal')?.classList.remove('show');
    // The AR owner must stop MediaStream tracks and render callbacks; directly
    // hiding the modal leaves the camera reserved and stale tracking alive.
    window.dispatchEvent(new CustomEvent('ar-tryon-close-request'));
  }
  if (e.ctrlKey && e.key === 'Enter') document.getElementById('getRecommendations')?.click();
});
