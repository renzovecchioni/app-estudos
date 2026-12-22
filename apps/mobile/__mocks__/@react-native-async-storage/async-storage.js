// Mock oficial em memória: os testes não precisam do módulo nativo. Cada suíte limpa o que usa
// com `AsyncStorage.clear()` no beforeEach.
module.exports = require("@react-native-async-storage/async-storage/jest/async-storage-mock");
