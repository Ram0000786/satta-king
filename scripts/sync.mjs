    if (MANUAL_KEYS.has(key)) {
      // Manual games ko auto-reset mat karo. User jo update karega, wahi rahega.
      if (isTwoDigit(item.today)) {
        manualTodayByGame.set(key, item.today);
      }
      continue;
    }
