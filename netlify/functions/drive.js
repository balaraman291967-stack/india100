
exports.handler = async (event, context) => {
  // Set CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  };

  // Handle preflight requests
  if (event.httpMethod === 'OPTIONS') {
    return {
      statusCode: 200,
      headers,
      body: ''
    };
  }

  const { action, folderId } = event.queryStringParameters || {};

  try {
    // Check if Google Drive is configured
    if (action === 'config') {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          configured: !!process.env.GOOGLE_API_KEY
        })
      };
    }

    // Ensure API key is available
    if (!process.env.GOOGLE_API_KEY) {
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({
          error: 'Google Drive API not configured'
        })
      };
    }

    // Handle file listing (example endpoint)
    if (action === 'list' && folderId) {
      // This would integrate with Google Drive API
      // For now, return a placeholder response
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          message: 'Google Drive integration ready',
          folderId: folderId,
          files: [] // Would contain actual files from Google Drive
        })
      };
    }

    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({
        error: 'Invalid request parameters'
      })
    };

  } catch (error) {
    console.error('Google Drive function error:', error);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: 'Internal server error'
      })
    };
  }
};
