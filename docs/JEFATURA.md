# Jefatura · Guía de uso

En Inicio → Jefatura, elige el año y pulsa «Por revisar» o el nombre de cualquier miembro de la plantilla. Puedes consultar la guardia, los saldos y el historial antes de abrir «Ajustar días».

- **CH concedido sin descuento** conserva el día del Excel y lo excluye del consumo de libres.
- **Ajuste de libres** suma o resta días al saldo de ese ejercicio. Admite medios días. La fecha es una referencia para el calendario, el ajuste se aplica al publicarlo.
- **Ajuste de asuntos propios o vacaciones** cambia el cupo de ese año. El arrastre y las anotaciones del Excel siguen aplicándose.
- **Asignación de CH** modifica la guardia a la que se imputa un libre. **Cierre** da por compensados los días pendientes de una guardia ya trabajada.
- **Incidencia revisada** justifica un aviso sin cambiar los saldos. Si cambia el texto de la alerta vuelve a mostrarse.

Comprueba la vista previa y explica el motivo sin incluir información sensible. Los motivos están en el registro compartido, cifrado con la misma contraseña que el cuadrante. La vista del grupo usa los datos compartidos. Cada móvil puede tener anotaciones personales adicionales.

## Publicación con aprobación

Sin vincular una cuenta adicional, Jefatura puede preparar una propuesta cifrada. Copia el código y envíalo a Administración por un canal de confianza. Administración abre «Importar propuesta», pega el código, confirma la identidad del remitente por separado y revisa el saldo antes de publicar. Tener la clave del grupo no demuestra la identidad del remitente.

## Publicación directa

Administración ya puede usar su configuración de publicación en GitHub Pages, rama main. El registro de intervenciones se guarda separado del Excel. No compartas el token del repositorio de CalGuard.

1. Quien tenga Jefatura crea en su cuenta de GitHub un [repositorio independiente](https://github.com/new), público, con README y rama main. Usa un nombre neutro y sin datos del grupo. Solo el editor autorizado debe poder escribir. No subas el Excel ni ficheros sin cifrar.
2. En [tokens de acceso granular](https://github.com/settings/personal-access-tokens/new), selecciona solo ese repositorio y habilita Contents con lectura y escritura. Guarda el token en tu gestor de contraseñas. CalGuard lo pide para publicar y no lo guarda.
3. En Jefatura → Acceso de edición, introduce usuario/repositorio y pulsa «Inicializar registro independiente». Comparte con Administración únicamente el identificador usuario/repositorio.
4. Administración verifica el propietario y que sea el único editor, introduce el mismo identificador, selecciona la ficha autorizada y pulsa «Vincular Jefatura». Cuando se despliegue el cambio, todos pueden usar Actualizar.
5. Antes de cambiar de responsable, Administración pulsa «Desvincular y conservar historial» mientras el registro siga disponible. Después retira el permiso de la ficha. Si alguien abandona el grupo, revisa también la contraseña compartida. Cambiarla requiere volver a cifrar los registros existentes con la clave nueva.

Los repositorios públicos permiten ver el contenido cifrado, fechas y metadatos de publicación. La atribución de la edición directa depende del control del repositorio vinculado. Mantén su historial y limita las personas con escritura. Si se pierde el acceso al registro o se cambian datos ya publicados, CalGuard puede conservar la última copia y pedir revisión.

## Comprobar y deshacer

Al abrir CalGuard o pulsar Actualizar se recupera el registro. Una marca en el calendario y un aviso en Inicio permiten consultar el cambio. Para deshacerlo, abre la persona y el año originales, pulsa «Revertir» e indica el motivo. El historial conserva ambas intervenciones. Administración puede revertir las de Jefatura. Si alguien publicó antes que tú, actualiza el panel y vuelve a comprobar el saldo.
