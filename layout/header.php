<!DOCTYPE html>
<html lang="es">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Sistema de Ventas - Minimarket</title>
    <link rel="icon" href="./favicon.ico?v=20261003a" sizes="any">
    <link rel="apple-touch-icon" href="./img/cajero-automatico.png">

    <!-- Único CSS optimizado -->
    <link rel="stylesheet" href="./css/root.css">
    <link rel="stylesheet" href="./css/styleshome.css?v=20261205a">
    <link rel="stylesheet" href="./css/panel.css?v=20261205a">
    <link rel="stylesheet" href="./css/popup.css?v=20260320a">

    <script src="./js/api_base.js?v=20261003a"></script>
    <script src="./js/autorizacion_seccion.js?v=20261227a"></script>
    <script src="./js/session_reservation.js?v=20261124a"></script>
    <script src="./js/acceso_sia.js?v=20261205a"></script>

    <!-- Font Awesome -->
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">

</head>

<body>
    <!-- ======= HEADER ======= -->
    <header class="header">
        <div class="header-brand">
            <img id="header-business-logo" src="" alt="Logo" class="header-logo hidden">
            <h3 id="header-business-name">Minimarket</h3>
        </div>

        <!-- Controles: modo oscuro y hamburguesa -->
        <div class="menu-controls">
            <button id="menu-toggle" class="menu-toggle" title="Menú">
                <i class="fas fa-bars"></i>
            </button>
        </div>
    </header>

    <!-- ======= SIDEBAR / NAV ======= -->
    <aside id="sidebar">
        <nav id="main-menu" class="nav-menu collapsed"><!-- «collapsed» se quita vía JS -->
            <button id="nav-sales-btn" class="btn" onclick="showSection('sales')"><i class="fas fa-shopping-cart menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">F1 Ventas</span></button>
            <!--<button class="btn" onclick="showSection('credit')">       <i class="fas fa-credit-card"></i> Créditos</button>
            <button class="btn" onclick="showSection('client')">       <i class="fas fa-user-friends"></i> Clientes</button>-->
            <button id="nav-product-btn" class="btn" data-sin-caja-area="section" data-sin-caja-key="product" onclick="showSection('product')"><i class="fas fa-box-open menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">F2 Productos</span></button>
            <button id="nav-inventory-btn" class="btn" data-sin-caja-area="section" data-sin-caja-key="inventory" onclick="showSection('inventory')"><i class="fas fa-warehouse menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">F3 Inventario</span></button>
            <button id="nav-shopping-btn" class="btn" onclick="showSection('shopping')"><i class="fas fa-shopping-cart menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">F4 Compras</span></button>
            <button id="nav-configuration-btn" class="btn" onclick="showSection('configuration')"><i class="fas fa-cog menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">Configuración</span></button>
            <!--<button class="btn" onclick="showSection('invoice')">      <i class="fas fa-file-invoice"></i> Facturas</button>-->
            <button id="nav-cut-btn" class="btn" onclick="showSection('cut')"><i class="fas fa-scissors menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">Corte</span></button>
            <button id="nav-reports-btn" class="btn" onclick="showSection('reports')"><i class="fas fa-chart-line menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">Reportes</span></button>
            <button class="btn" id="logout"><i class="fas fa-sign-out-alt menu-btn-icon" aria-hidden="true"></i><span class="menu-btn-label">Salir</span></button>
        </nav>
    </aside>
